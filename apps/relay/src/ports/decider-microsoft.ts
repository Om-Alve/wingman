import type { Speaker } from "@backchannel/shared";
import { z } from "zod";
import { tidy } from "../text";
import type { DeciderInput, DeciderPort, Side, TurnDecision, TurnKind } from "./decider";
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
      true: "A hard question about the wearer's experience, evidence, or fit; an objection or doubt; or a clear opening to make the ask",
      false: "Small talk, an easy question, logistics, agreement, or the end of the conversation",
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
};

export type MicrosoftDeciderOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl: Fetch;
  timeoutMs?: number;
  wording?: DecisionWording;
};

// Measured on Nov 27: median 345 ms, 99th percentile 1,100 ms over a kept-alive connection.
export const DECIDER_TIMEOUT_MS = 1_200;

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

export function decisionRequestBody(model: string, input: DeciderInput, wording: DecisionWording) {
  const { speaker, kind, needsLine, turnedAgainst } = wording;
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
  }),
});

type Reading = { ok: true; decision: TurnDecision } | { ok: false; reason: string };

export function readDecision(body: unknown, wording: DecisionWording): Reading {
  const parsed = ResponseSchema.safeParse(body);
  if (!parsed.success) return { ok: false, reason: "response failed the schema" };
  const { speaker, kind, needs_line, turned_against } = parsed.data.answers;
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
    decision: {
      speaker: me > them ? "me" : "them",
      speakerProbability: Math.max(me, them),
      kind: chosen.kind,
      needsLine: needs_line.noul,
      turnedAgainst: turned_against.noul,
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
  const url = systemOneUrl(options.baseUrl);

  async function request(input: DeciderInput, signal: AbortSignal): Promise<Reading> {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      body: JSON.stringify(decisionRequestBody(model, input, wording)),
      signal,
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    return readDecision(await response.json(), wording);
  }

  return {
    // Measured on Nov 27: a cold connection took 2.2 s, past the timeout, and a kept one was
    // still fast after two idle minutes. Any answer opens it, so this asks for nothing.
    warm() {
      void fetchImpl(options.baseUrl, { method: "GET" })
        .then((response) => response.arrayBuffer())
        .catch(() => undefined);
    },
    async decide(input) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const reading = await request(input, controller.signal).catch(
        (error: unknown): Reading => ({
          ok: false,
          reason: controller.signal.aborted
            ? `timed out after ${timeoutMs} ms`
            : `request failed: ${describeError(error)}`,
        }),
      );
      clearTimeout(timer);
      if (reading.ok) return reading.decision;
      console.warn(`[relay] decider ${model} failed: ${reading.reason}`);
      return null;
    },
  };
}
