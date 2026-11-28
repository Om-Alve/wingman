import type { Speaker } from "@backchannel/shared";
import { z } from "zod";
import { tidy } from "../text";
import type {
  DeciderInput,
  DeciderPort,
  MatchInput,
  QuestionMatch,
  Side,
  TurnDecision,
  TurnKind,
} from "./decider";
import type { Fetch } from "./fetch";

// An option's name is what the model answers with. A speaker option with no side is a way to
// abstain, which lowers the probability of both sides.
export type SpeakerOption = { name: string; side: Side | null; description: string };
export type KindOption = { name: string; kind: TurnKind; description: string };

// The decision model's answers move with the wording of the state, the questions, and the
// options, and with the options' order, so all of it is data the eval can vary.
export type DecisionWording = {
  labels: Record<Speaker, string>;
  profileChars: number;
  contextTurns: number;
  shownLines: number;
  speaker: { instructions: string; options: SpeakerOption[] };
  kind: { instructions: string; options: KindOption[] };
  needsLine: { instructions: string; criteria: { true: string; false: string } | null };
  turnedAgainst: { instructions: string; criteria: { true: string; false: string } | null };
  // {ask} in instructions stands for the wearer's ask. The state shows only the last few turns,
  // so the question lists what the wearer has said, newest last, up to lines of lineChars each.
  askMade: {
    instructions: string;
    criteria: { true: string; false: string } | null;
    lines: number;
    lineChars: number;
  };
};

// Tuned on the tuning half of evals/decider-turns.json with eval:decider, which keeps the
// wordings that lost.
export const DECISION_WORDING: DecisionWording = {
  labels: { me: "wearer", them: "other", unknown: "someone" },
  profileChars: 500,
  contextTurns: 6,
  shownLines: 3,
  speaker: {
    instructions:
      "Two people are talking: the wearer and the other person. Who said latest_turn? Speech is cut into pieces, so latest_turn may finish the sentence or thought of the line before it, and then the same person said it.",
    options: [
      {
        name: "wearer",
        side: "me",
        description:
          "The wearer said it. It fits their background or goal, answers what the other person just said, or asks the other person to repeat or explain something.",
      },
      {
        name: "other",
        side: "them",
        description:
          "The other person said it. It fits their role, or asks about or reacts to the wearer.",
      },
    ],
  },
  kind: {
    instructions: "If the other person said latest_turn, what kind of turn is it?",
    options: [
      {
        name: "objection",
        kind: "objection",
        description:
          "The other person doubts, challenges, or pushes back on the wearer, even when it is phrased as a question",
      },
      {
        name: "question_to_wearer",
        kind: "question",
        description:
          "The other person asks the wearer for information, with no doubt or challenge in it",
      },
      {
        name: "opening_for_the_ask",
        kind: "opening",
        description: "The other person invites the wearer to say what they want or offers help",
      },
      {
        name: "statement",
        kind: "statement",
        description:
          "The other person shares information or small talk that needs no particular reply",
      },
      {
        name: "closing",
        kind: "closing",
        description: "The other person is ending the conversation",
      },
    ],
  },
  needsLine: {
    instructions:
      "Assume the other person said latest_turn. Does the wearer need a line to say now? Greetings, easy questions about why they came over, requests to send something, and goodbyes need none.",
    criteria: {
      true: "A hard question about the wearer's experience, evidence, or fit; an objection or doubt; a clear opening to make the ask; or a referral, contact name, or concrete next step the wearer should confirm or act on",
      false:
        "Small talk, an easy question, routine scheduling, plain agreement, or the end of the conversation",
    },
  },
  turnedAgainst: {
    instructions:
      "Assume the other person said latest_turn. Has the conversation just turned against the wearer?",
    criteria: {
      true: "The other person dismisses the wearer, loses patience, or has caught the wearer's last answer as weak, vague, or wrong",
      false:
        "A friendly or neutral turn, a fair question, a first doubt about the idea, or a polite close",
    },
  },
  askMade: {
    instructions:
      'The wearer came to ask the other person for this: "{ask}". Has the wearer already asked for it, in any words, at any point so far?',
    criteria: null,
    lines: 12,
    lineChars: 300,
  },
};

// The match request asks one choice question: each prepared question is an option, named by its
// place from 1 where {n} stands in optionName, and described by its own words where {question}
// stands in description and its prepared answer where {answer} does; the none option is last.
export type MatchWording = {
  labels: Record<Speaker, string>;
  contextTurns: number;
  instructions: string;
  optionName: string;
  description: string;
  none: { name: string; description: string };
};

// Tuned on the tuning half of evals/match-turns.json with eval:decider -- --match. Without the
// follow-up clause in the none option, a follow-up on an answer the wearer had just given scored
// up to 0.89 for the question it followed. On evals/match-bank-turns.json, banks of up to 12, each
// option's answer lifted the right answers sent once each at 0.8 from 9 to 15 of 39 turns that
// asked a prepared question, with one wrong, and at 0.9 from 8 to 11, with none wrong.
export const MATCH_WORDING: MatchWording = {
  labels: DECISION_WORDING.labels,
  contextTurns: 4,
  instructions:
    "Before this conversation the wearer prepared answers to questions the other person might ask. Which of the prepared questions does latest_turn ask, in any words?",
  optionName: "question_{n}",
  description: "{question} (prepared answer: {answer})",
  none: {
    name: "none",
    description:
      "latest_turn asks none of the prepared questions, or follows up on an answer the wearer already gave",
  },
};

export type MicrosoftDeciderOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl: Fetch;
  timeoutMs?: number;
  wording?: DecisionWording;
  matchWording?: MatchWording;
};

// Measured on Nov 27: median 345 ms, 99th percentile 1,100 ms over a kept-alive connection.
export const DECIDER_TIMEOUT_MS = 1_200;

// decide() and match() run in parallel on each turn, so warm two sockets up front.
export const DECIDER_WARM_SOCKETS = 2;

export function systemOneUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/systemone`;
}

export function decisionState(input: DeciderInput, wording: DecisionWording) {
  const { wearer, other } = input;
  const { labels } = wording;
  return {
    wearer:
      wearer === null ? "unknown" : `${wearer.name}. ${tidy(wearer.summary, wording.profileChars)}`,
    wearer_goal: input.goal === "" ? "(none stated)" : input.goal,
    other_person:
      other === null
        ? "unknown"
        : [other.name, [other.role, other.company].filter((part) => part !== "").join(" at ")]
            .filter((part) => part !== "")
            .join(", "),
    conversation_so_far: input.turns
      .slice(-wording.contextTurns)
      .map((turn) => `${labels[turn.speaker]}: ${turn.text}`),
    lines_shown_to_wearer: input.shown.slice(-wording.shownLines),
    latest_turn: input.latest,
  };
}

const criteriaOf = (options: ReadonlyArray<{ name: string; description: string }>) =>
  Object.fromEntries(options.map((option) => [option.name, option.description]));

// The ask and the wearer's own lines go in this question alone, so the other answers read the
// same state as before it was added.
export function askMadeInstructions(input: DeciderInput, wording: DecisionWording): string {
  const { askMade } = wording;
  const mine = input.turns.filter((turn) => turn.speaker === "me");
  const said = mine
    .slice(mine.length - Math.min(askMade.lines, mine.length))
    .map((turn) => `- ${tidy(turn.text, askMade.lineChars)}`);
  const question = askMade.instructions.replace("{ask}", input.ask === "" ? input.goal : input.ask);
  if (askMade.lines === 0) return question;
  return [
    question,
    "What the wearer has said so far, oldest first:",
    ...(said.length === 0 ? ["(nothing yet)"] : said),
  ].join("\n");
}

export function decisionRequestBody(model: string, input: DeciderInput, wording: DecisionWording) {
  const { speaker, kind, needsLine, turnedAgainst, askMade } = wording;
  return {
    model,
    state: decisionState(input, wording),
    questions: {
      speaker: {
        type: "choice",
        instructions: speaker.instructions,
        criteria: criteriaOf(speaker.options),
      },
      kind: { type: "choice", instructions: kind.instructions, criteria: criteriaOf(kind.options) },
      needs_line: {
        type: "noul",
        instructions: needsLine.instructions,
        ...(needsLine.criteria === null ? {} : { criteria: needsLine.criteria }),
      },
      turned_against: {
        type: "noul",
        instructions: turnedAgainst.instructions,
        ...(turnedAgainst.criteria === null ? {} : { criteria: turnedAgainst.criteria }),
      },
      ask_made: {
        type: "noul",
        instructions: askMadeInstructions(input, wording),
        ...(askMade.criteria === null ? {} : { criteria: askMade.criteria }),
      },
    },
  };
}

const ChoiceSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
});

const NoulSchema = z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) });

const ResponseSchema = z.object({
  answers: z.object({
    speaker: ChoiceSchema,
    kind: ChoiceSchema,
    needs_line: NoulSchema,
    turned_against: NoulSchema,
    ask_made: NoulSchema,
  }),
});

type Reading<T> = { ok: true; value: T } | { ok: false; reason: string };

export function readDecision(body: unknown, wording: DecisionWording): Reading<TurnDecision> {
  const parsed = ResponseSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "response failed the schema" };
  const { speaker, kind, needs_line, turned_against, ask_made } = parsed.data.answers;
  const sideProbability = (side: Side) =>
    wording.speaker.options
      .filter((option) => option.side === side)
      .reduce((sum, option) => sum + (speaker.probabilities[option.name] ?? 0), 0);
  const me = sideProbability("me");
  const them = sideProbability("them");
  const chosen = wording.kind.options.find((option) => option.name === kind.choice);
  if (me + them === 0 || chosen === undefined) {
    return { ok: false, reason: "answer names an unknown option" };
  }
  return {
    ok: true,
    value: {
      speaker: me > them ? "me" : "them",
      speakerProbability: Math.max(me, them),
      kind: chosen.kind,
      needsLine: needs_line.noul,
      turnedAgainst: turned_against.noul,
      askMade: ask_made.noul,
    },
  };
}

const optionName = (wording: MatchWording, index: number) =>
  wording.optionName.replace("{n}", String(index + 1));

export function matchRequestBody(model: string, input: MatchInput, wording: MatchWording) {
  const { labels } = wording;
  return {
    model,
    state: {
      conversation_so_far: input.turns
        .slice(-wording.contextTurns)
        .map((turn) => `${labels[turn.speaker]}: ${turn.text}`),
      latest_turn: input.latest,
    },
    questions: {
      asks: {
        type: "choice",
        instructions: wording.instructions,
        criteria: Object.fromEntries([
          ...input.prepared.map(({ question, answer }, index) => [
            optionName(wording, index),
            wording.description.replace("{question}", question).replace("{answer}", answer),
          ]),
          [wording.none.name, wording.none.description],
        ]),
      },
    },
  };
}

const MatchResponseSchema = z.object({ answers: z.object({ asks: ChoiceSchema }) });

export function readMatch(
  body: unknown,
  questions: number,
  wording: MatchWording,
): Reading<QuestionMatch> {
  const parsed = MatchResponseSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "response failed the schema" };
  const { choice, probabilities } = parsed.data.answers.asks;
  const names = Array.from({ length: questions }, (_, index) => optionName(wording, index));
  if (choice !== wording.none.name && !names.includes(choice)) {
    return { ok: false, reason: "answer names an unknown option" };
  }
  const asked = names.map((name) => probabilities[name] ?? 0);
  const total = asked.reduce((sum, probability) => sum + probability, 0);
  return {
    ok: true,
    value: {
      probabilities: asked,
      noneProbability: probabilities[wording.none.name] ?? Math.max(0, 1 - total),
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

export function createMicrosoftDecider(options: MicrosoftDeciderOptions): DeciderPort {
  const { apiKey, model, fetchImpl } = options;
  const timeoutMs = options.timeoutMs ?? DECIDER_TIMEOUT_MS;
  const wording = options.wording ?? DECISION_WORDING;
  const matchWording = options.matchWording ?? MATCH_WORDING;
  const url = systemOneUrl(options.baseUrl);

  function warmOne() {
    void fetchImpl(options.baseUrl, { method: "GET" })
      .then((response) => response.arrayBuffer())
      .catch(() => undefined);
  }

  // Null on a timeout, an error, or an answer that could not be read, with one warning.
  async function ask<T>(
    what: string,
    body: unknown,
    read: (answer: unknown) => Reading<T>,
  ): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let transportFailed = false;
    const reading = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .then(
        async (response): Promise<Reading<T>> =>
          response.ok
            ? read(await response.json())
            : { ok: false, reason: `HTTP ${response.status}` },
      )
      .catch((error: unknown): Reading<T> => {
        // An abort or network failure destroys the socket; a SyntaxError came from reading a
        // response over a working connection.
        transportFailed = controller.signal.aborted || !(error instanceof SyntaxError);
        return {
          ok: false,
          reason: controller.signal.aborted
            ? `timed out after ${timeoutMs} ms`
            : `request failed: ${describeError(error)}`,
        };
      });
    clearTimeout(timer);
    if (reading.ok) return reading.value;
    if (transportFailed) warmOne();
    console.warn(`[relay] ${what} ${model} failed: ${reading.reason}`);
    return null;
  }

  return {
    // Measured on Nov 27: a cold connection took 1.6 to 2.2 s, past the 1,200 ms timeout, and a
    // kept one was still fast after two idle minutes. decide() and match() run in parallel on each
    // turn, so warming two sockets keeps match() from hitting a cold TLS handshake and aborting on
    // every turn before its socket can enter the pool.
    warm() {
      for (let slot = 0; slot < DECIDER_WARM_SOCKETS; slot++) warmOne();
    },
    decide(input) {
      return ask("decider", decisionRequestBody(model, input, wording), (answer) =>
        readDecision(answer, wording),
      );
    },
    match(input) {
      return ask("matcher", matchRequestBody(model, input, matchWording), (answer) =>
        readMatch(answer, input.prepared.length, matchWording),
      );
    },
  };
}
