import type Anthropic from "@anthropic-ai/sdk";
import {
  type ContactDossier,
  DEBRIEF_LIMITS,
  type Intent,
  IntentSchema,
  IsoDateTimeSchema,
  OutcomeSchema,
  type Speaker,
} from "@backchannel/shared";
import { z } from "zod";
import type { BriefDraft, BriefInput } from "../briefs/draft";
import {
  BRIEF_INSTRUCTIONS,
  BRIEF_JSON_SCHEMA,
  BRIEF_LINE_TARGET_WORDS,
  briefMessage,
  IF_ASKED_INSTRUCTIONS,
  IF_ASKED_JSON_SCHEMA,
  readBriefAnswer,
  readIfAskedAnswer,
} from "../briefs/prompt";
import {
  DEBRIEF_TEXT_LIMITS,
  type DebriefDraft,
  type DebriefInput,
  minutesLabel,
} from "../debrief/draft";
import { lessonText } from "../playbook";
import { comparable, tidy, tidyAll } from "../text";
import { weekdayName, zonedIso } from "../time-zone";
import { type CueAnswer, cueSystem, cueUserMessage, parseCueAnswer } from "./cue";
import type { FollowUpDraft, FollowUpInput, KnownPerson, LlmPort } from "./llm";

type ResponseBlock = { type: string; text?: string; name?: string; input?: unknown };

export type MessagesRequest = Anthropic.MessageCreateParamsNonStreaming;

export type MessagesResponse = { stop_reason: string | null; content: readonly ResponseBlock[] };

export type MessagesClient = {
  messages: {
    create(request: MessagesRequest, options: { signal: AbortSignal }): Promise<MessagesResponse>;
  };
};

export type ClaudeLlmOptions = {
  client: MessagesClient;
  model: string;
  briefModel: string;
  fallback: LlmPort;
  timeoutMs?: number;
  followUpTimeoutMs?: number;
  briefTimeoutMs?: number;
  cueTimeoutMs?: number;
  debriefTimeoutMs?: number;
};

type Outcome<T> = { ok: true; value: T } | { ok: false; reason: string };

type Method = keyof LlmPort;

export const ROUTE_TOOL_NAME = "route_intent";
export const FOLLOW_UP_TOOL_NAME = "plan_follow_up";
export const BRIEF_TOOL_NAME = "write_brief";
export const IF_ASKED_TOOL_NAME = "prepare_answers";
export const DEBRIEF_TOOL_NAME = "write_debrief";

const DEFAULT_TIMEOUT_MS = 4_000;
// Measured on the deployed model: follow-up plans took 3.3 to over 4 seconds at low effort.
const DEFAULT_FOLLOW_UP_TIMEOUT_MS = 8_000;
const DEFAULT_BRIEF_TIMEOUT_MS = 25_000;
// Measured on the deployed model: a cue took 3.9 s at the median, with thinking always on.
const DEFAULT_CUE_TIMEOUT_MS = 8_000;
const DEFAULT_DEBRIEF_TIMEOUT_MS = 40_000;
// Thinking is always on for the deployed model, and thinking tokens count toward max_tokens.
const ROUTE_MAX_TOKENS = 1_000;
const FOLLOW_UP_MAX_TOKENS = 2_000;
const FOLLOW_UP_MESSAGE_MAX_CHARS = 400;
const FOLLOW_UP_NOTE_MAX_CHARS = 200;
const BRIEF_MAX_TOKENS = 4_000;
const CUE_MAX_TOKENS = 2_000;
const DEBRIEF_MAX_TOKENS = 4_000;
const DEBRIEF_PROFILE_CHARS = 1_500;
const DEBRIEF_TRANSCRIPT_CHARS = 16_000;

// The deployed model rejects a forced tool_choice, so each structured call asks for its tool in
// the system prompt and treats a reply without that tool call as a failure.
function callTheTool(toolName: string): string {
  return `Always answer by calling the ${toolName} tool exactly once. Never answer in plain text.`;
}

const ROUTE_SYSTEM = [
  "You route one spoken command from someone wearing smart glasses at a networking event.",
  "Pick BRIEF when they name one person, with or without what they want from that person, such as 'Tim Cook from Apple, I want an internship' or 'Elena from TonX'.",
  "For BRIEF, person is the name, company is the company they named or empty, and goal is what they want in their own words without the leading 'I want to' or 'I'd like to', or empty when they stated no goal.",
  "Pick FOLLOW_UP when they want something sent or scheduled after a conversation.",
  "Pick UNKNOWN when it is none of these.",
  "Speech recognition mangles names. When a name or description plausibly means a known person, use that person's full name exactly as listed, and their company.",
  "Keep asks and goals short and in the wearer's words.",
  "Never invent people.",
  callTheTool(ROUTE_TOOL_NAME),
].join(" ");

const ROUTE_TOOL: Anthropic.Tool = {
  name: ROUTE_TOOL_NAME,
  description: "Record what the wearer asked for.",
  input_schema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["BRIEF", "FOLLOW_UP", "UNKNOWN"],
        description: "What the wearer asked for.",
      },
      company: {
        type: "string",
        description: "BRIEF only. The person's company as named, or empty when none was named.",
      },
      goal: {
        type: "string",
        description:
          "BRIEF only. What the wearer wants from the person, such as 'an internship' or 'pitch our seed round', or empty when they stated no goal.",
      },
      person: {
        type: "string",
        description: "BRIEF and FOLLOW_UP only. The person to brief on or follow up with.",
      },
      asks: {
        type: "array",
        items: { type: "string" },
        description:
          "FOLLOW_UP only. Each thing to send or schedule, one short item each, in the wearer's words.",
      },
    },
    required: ["kind"],
  },
};

const FOLLOW_UP_SYSTEM = [
  "You plan the follow-up after someone wearing smart glasses met a person at a networking event.",
  "Write the Telegram message the wearer sends that person: thank them by first name, then cover each ask in one short sentence.",
  "When an ask mentions the deck and a deck URL is given, include the URL.",
  `The message is at most ${FOLLOW_UP_MESSAGE_MAX_CHARS} characters. No emojis, no markdown.`,
  `Write a one-line CRM note of the asks, at most ${FOLLOW_UP_NOTE_MAX_CHARS} characters.`,
  "Set meeting only when an ask names a day and a time: the next such time after now in the wearer's time zone, 30 minutes long, as ISO 8601 with that zone's offset.",
  "An hour from 1 to 7 with no am or pm means the afternoon.",
  "Title the meeting 'Coffee with <first name>' when the ask mentions coffee, else 'Meet <first name>'.",
  callTheTool(FOLLOW_UP_TOOL_NAME),
].join(" ");

const FOLLOW_UP_TOOL: Anthropic.Tool = {
  name: FOLLOW_UP_TOOL_NAME,
  description: "Record the follow-up message, the CRM note, and the meeting to hold.",
  input_schema: {
    type: "object",
    properties: {
      message: { type: "string", description: "The Telegram message to the person." },
      note: { type: "string", description: "The one-line CRM note." },
      meeting: {
        type: "object",
        description: "Only when an ask names a day and a time. Omit otherwise.",
        properties: {
          title: { type: "string" },
          startIso: { type: "string", description: "ISO 8601 with the zone's offset." },
          endIso: { type: "string", description: "ISO 8601 with the zone's offset." },
        },
        required: ["title", "startIso", "endIso"],
      },
    },
    required: ["message", "note"],
  },
};

const FollowUpToolInputSchema = z.object({
  message: z.string(),
  note: z.string(),
  meeting: z
    .object({ title: z.string(), startIso: IsoDateTimeSchema, endIso: IsoDateTimeSchema })
    .nullish(),
});

// Measured on the brief model: told 110 characters for debrief lines, it wrote up to 130.
const DEBRIEF_LINE_TARGET_WORDS = 16;

const BRIEF_SYSTEM = `${BRIEF_INSTRUCTIONS} ${callTheTool(BRIEF_TOOL_NAME)}`;

const BRIEF_TOOL: Anthropic.Tool = {
  name: BRIEF_TOOL_NAME,
  description: "Record the brief the wearer reads before the conversation.",
  input_schema: BRIEF_JSON_SCHEMA,
};

const IF_ASKED_SYSTEM = `${IF_ASKED_INSTRUCTIONS} ${callTheTool(IF_ASKED_TOOL_NAME)}`;

const IF_ASKED_TOOL: Anthropic.Tool = {
  name: IF_ASKED_TOOL_NAME,
  description: "Record what the person is likely to ask and the line the wearer says back.",
  input_schema: IF_ASKED_JSON_SCHEMA,
};

const STRING_LIST = { type: "array", items: { type: "string" } } as const;

const DEBRIEF_SYSTEM = [
  "You write the debrief for someone wearing smart glasses, right after a face-to-face conversation.",
  "The message gives the transcript of the conversation the wearer just had. Speaker labels come from speech recognition and can be wrong, so reason from content as well as labels.",
  "The wearer wanted the goal stated in the message. Judge the outcome honestly against it: achieved only when the other person agreed to the thing itself, progress when a concrete next step exists, missed when the ask was declined or never made, unclear otherwise.",
  "recap: one sentence on what happened.",
  "wentWell and improve: specific to this conversation, each referring to something that was actually said, written to the wearer as you. Phrase each improve line as what to do next time, not as what went wrong.",
  "commitments: only things someone explicitly said they would do. A suggestion is not a commitment unless the other side said they would do it. owner is me for the wearer and them for the other person.",
  "nextStep: the single most useful thing for the wearer to do within two days, in one short sentence. Empty when there is nothing to do.",
  `lessons: at most ${DEBRIEF_LIMITS.lessons}. Each is one sentence about how the wearer talks, asks, or answers, that they could apply in a different conversation with a different person and a different goal. Phrase it as an instruction, ground it in something that happened here, and leave out this conversation's topic and product. Never restate a line that is already in the playbook.`,
  "If the transcript is too thin to judge, say so in the recap and return no lessons.",
  "Use only what the transcript, the brief, and the profile say. Never invent facts about the wearer or the other person.",
  `At most ${DEBRIEF_LIMITS.wentWell} wentWell lines, ${DEBRIEF_LIMITS.improve} improve lines, and ${DEBRIEF_LIMITS.commitments} commitments.`,
  `Character limits: recap ${DEBRIEF_TEXT_LIMITS.recap}, each wentWell line ${DEBRIEF_TEXT_LIMITS.wentWell}, each improve line ${DEBRIEF_TEXT_LIMITS.improve}, each commitment ${DEBRIEF_TEXT_LIMITS.commitment}, nextStep ${DEBRIEF_TEXT_LIMITS.nextStep}, each lesson ${DEBRIEF_TEXT_LIMITS.lesson}.`,
  `Aim for ${DEBRIEF_LINE_TARGET_WORDS} words or fewer in each wentWell, improve, and commitment line, and ${BRIEF_LINE_TARGET_WORDS} or fewer in each lesson, because a longer line is cut off mid-sentence.`,
  "Plain sentences. No emojis, no markdown.",
  callTheTool(DEBRIEF_TOOL_NAME),
].join(" ");

const DEBRIEF_TOOL: Anthropic.Tool = {
  name: DEBRIEF_TOOL_NAME,
  description: "Record the debrief of the conversation.",
  input_schema: {
    type: "object",
    properties: {
      outcome: { type: "string", enum: ["achieved", "progress", "missed", "unclear"] },
      recap: { type: "string" },
      wentWell: STRING_LIST,
      improve: STRING_LIST,
      commitments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            owner: { type: "string", enum: ["me", "them"] },
            text: { type: "string" },
          },
          required: ["owner", "text"],
        },
      },
      nextStep: { type: "string" },
      lessons: STRING_LIST,
    },
    required: ["outcome", "recap", "wentWell", "improve", "commitments", "nextStep", "lessons"],
  },
};

const DebriefToolInputSchema = z.object({
  outcome: OutcomeSchema,
  recap: z.string(),
  wentWell: z.array(z.string()).default([]),
  improve: z.array(z.string()).default([]),
  commitments: z.array(z.object({ owner: z.enum(["me", "them"]), text: z.string() })).default([]),
  nextStep: z.string().default(""),
  lessons: z.array(z.string()).default([]),
});

const SPEAKER_LABELS: Record<Speaker, string> = { me: "Wearer", them: "Them", unknown: "Unknown" };

// The newest turns that fit, oldest first, because the end of a conversation decides its outcome.
export function debriefTranscript(turns: DebriefInput["turns"]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (const turn of [...turns].reverse()) {
    const line = `${SPEAKER_LABELS[turn.speaker]}: ${turn.text}`;
    if (chars + line.length > DEBRIEF_TRANSCRIPT_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  const omitted = turns.length - lines.length;
  return [...(omitted === 0 ? [] : [`(${omitted} earlier turns omitted)`]), ...lines.reverse()];
}

function debriefBriefLines(brief: DebriefInput["brief"]): string[] {
  if (brief === null) return ["Brief: (none)"];
  const { person } = brief;
  return [
    `Brief on ${person.name}${person.company === "" ? "" : `, ${person.company}`}:`,
    `Headline: ${person.headline}`,
    ...(brief.ask === "" ? [] : [`Planned ask: ${brief.ask}`]),
  ];
}

export function debriefMessage(input: DebriefInput): string {
  const { wearer, playbook, cues } = input;
  return [
    `Goal: ${input.goal === "" ? "(none stated)" : input.goal}`,
    `Length: ${minutesLabel(input.minutes)}`,
    "",
    wearer === null ? "Wearer profile: (none)" : `Wearer: ${wearer.name}`,
    ...(wearer === null ? [] : ["Wearer profile:", tidy(wearer.summary, DEBRIEF_PROFILE_CHARS)]),
    "",
    ...debriefBriefLines(input.brief),
    "",
    "Playbook:",
    ...(playbook.length === 0 ? ["(none)"] : playbook.map((lesson) => `- ${lesson}`)),
    "",
    "Cues shown to the wearer, oldest first:",
    ...(cues.length === 0
      ? ["(none)"]
      : cues.map((cue) => `- ${cue.kind.toUpperCase()}: ${cue.text}`)),
    "",
    "Transcript, oldest first:",
    ...debriefTranscript(input.turns),
  ].join("\n");
}

function routeMessage(transcript: string, knownPeople: readonly KnownPerson[]): string {
  const people = knownPeople.map(({ name, company }) => `- ${name}, ${company}`);
  return [
    "Known people:",
    ...(people.length === 0 ? ["(none)"] : people),
    "",
    `Transcript: ${transcript}`,
  ].join("\n");
}

function describePerson(label: string, contact: ContactDossier): string {
  const role = contact.role === undefined ? "" : `, ${contact.role}`;
  return `${label}: ${contact.name}${role} at ${contact.company}`;
}

function followUpMessage({ person, asks, now, timeZone, deckUrl }: FollowUpInput): string {
  return [
    describePerson("Person", person),
    "Asks:",
    ...asks.map((ask) => `- ${ask}`),
    `Deck URL: ${deckUrl ?? "none"}`,
    `Now: ${weekdayName(now, timeZone)} ${zonedIso(now, timeZone)} (${timeZone})`,
  ].join("\n");
}

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (reason: string): Outcome<never> => ({ ok: false, reason });

function toolInput(response: MessagesResponse, toolName: string): Outcome<unknown> {
  const call = response.content.find(
    (block) => block.type === "tool_use" && block.name === toolName,
  );
  return call === undefined
    ? fail(`no ${toolName} tool call (stop reason ${response.stop_reason})`)
    : ok(call.input);
}

function readIntent(response: MessagesResponse, transcript: string): Outcome<Intent> {
  const call = toolInput(response, ROUTE_TOOL_NAME);
  if (!call.ok) return call;
  const input = call.value;
  const parsed = IntentSchema.safeParse(
    typeof input === "object" && input !== null
      ? { company: "", goal: "", ...input, transcript }
      : input,
  );
  return parsed.success ? ok(parsed.data) : fail(`${ROUTE_TOOL_NAME} input failed the schema`);
}

function readBrief(response: MessagesResponse, input: BriefInput): Outcome<BriefDraft> {
  const call = toolInput(response, BRIEF_TOOL_NAME);
  if (!call.ok) return call;
  return readBriefAnswer(call.value, input, `${BRIEF_TOOL_NAME} input`);
}

function readDebrief(response: MessagesResponse, input: DebriefInput): Outcome<DebriefDraft> {
  const call = toolInput(response, DEBRIEF_TOOL_NAME);
  if (!call.ok) return call;
  const parsed = DebriefToolInputSchema.safeParse(call.value);
  if (!parsed.success) return fail(`${DEBRIEF_TOOL_NAME} input failed the schema`);
  const draft = parsed.data;
  const recap = tidy(draft.recap, DEBRIEF_TEXT_LIMITS.recap);
  if (recap === "") return fail("no recap");
  const playbook = new Set(
    input.playbook.flatMap((line) => [comparable(line), comparable(lessonText(line))]),
  );
  return ok({
    outcome: draft.outcome,
    recap,
    wentWell: tidyAll(draft.wentWell, DEBRIEF_TEXT_LIMITS.wentWell, DEBRIEF_LIMITS.wentWell),
    improve: tidyAll(draft.improve, DEBRIEF_TEXT_LIMITS.improve, DEBRIEF_LIMITS.improve),
    commitments: draft.commitments
      .map(({ owner, text }) => ({ owner, text: tidy(text, DEBRIEF_TEXT_LIMITS.commitment) }))
      .filter((commitment) => commitment.text !== "")
      .slice(0, DEBRIEF_LIMITS.commitments),
    nextStep: tidy(draft.nextStep, DEBRIEF_TEXT_LIMITS.nextStep),
    // A lesson stays in the playbook, so one that does not fit whole is dropped, never cut.
    lessons: draft.lessons
      .map((lesson) => tidy(lesson, Number.MAX_SAFE_INTEGER))
      .filter(
        (lesson) =>
          lesson !== "" &&
          lesson.length <= DEBRIEF_TEXT_LIMITS.lesson &&
          !playbook.has(comparable(lesson)),
      )
      .slice(0, DEBRIEF_LIMITS.lessons),
  });
}

function readCue(response: MessagesResponse): Outcome<CueAnswer> {
  if (response.stop_reason !== "end_turn") return fail(`stop reason ${response.stop_reason}`);
  const text = response.content
    .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
    .join("\n");
  const answer = parseCueAnswer(text);
  return answer === null ? fail("unparseable answer") : ok(answer);
}

function readFollowUp(response: MessagesResponse, now: Date): Outcome<FollowUpDraft> {
  const call = toolInput(response, FOLLOW_UP_TOOL_NAME);
  if (!call.ok) return call;
  const parsed = FollowUpToolInputSchema.safeParse(call.value);
  if (!parsed.success) return fail(`${FOLLOW_UP_TOOL_NAME} input failed the schema`);
  const message = tidy(parsed.data.message, FOLLOW_UP_MESSAGE_MAX_CHARS);
  const note = tidy(parsed.data.note, FOLLOW_UP_NOTE_MAX_CHARS);
  if (message === "" || note === "") return fail("no message or note");
  const meeting = parsed.data.meeting ?? null;
  if (meeting !== null) {
    const start = Date.parse(meeting.startIso);
    if (Date.parse(meeting.endIso) <= start) return fail("meeting ends before it starts");
    if (start <= now.getTime()) return fail("meeting starts in the past");
  }
  return ok({ message, note, meeting });
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const status = "status" in error && typeof error.status === "number" ? ` ${error.status}` : "";
  return `${error.constructor.name}${status}`;
}

export function createClaudeLlm(options: ClaudeLlmOptions): LlmPort {
  const {
    client,
    model,
    briefModel,
    fallback,
    timeoutMs: defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
    followUpTimeoutMs = DEFAULT_FOLLOW_UP_TIMEOUT_MS,
    briefTimeoutMs = DEFAULT_BRIEF_TIMEOUT_MS,
    cueTimeoutMs = DEFAULT_CUE_TIMEOUT_MS,
    debriefTimeoutMs = DEFAULT_DEBRIEF_TIMEOUT_MS,
  } = options;

  async function attempt<T>(
    request: MessagesRequest,
    read: (response: MessagesResponse) => Outcome<T>,
    timeoutMs: number,
  ): Promise<Outcome<T>> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<Outcome<T>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(fail(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    const answered = client.messages
      .create(request, { signal: controller.signal })
      .then(read, (error: unknown) => fail(`request failed: ${describeError(error)}`));
    const outcome = await Promise.race([answered, timedOut]);
    clearTimeout(timer);
    return outcome;
  }

  async function guarded<T>(
    method: Method,
    request: MessagesRequest,
    read: (response: MessagesResponse) => Outcome<T>,
    useFallback: () => Promise<T>,
    timeoutMs = defaultTimeoutMs,
  ): Promise<T> {
    const outcome = await attempt(request, read, timeoutMs);
    if (outcome.ok) return outcome.value;
    console.warn(`[relay] llm ${method} fell back to rules: ${outcome.reason}`);
    return useFallback();
  }

  return {
    async routeIntent(input) {
      const { transcript, knownPeople } = input;
      if (transcript.trim() === "") return { kind: "UNKNOWN", transcript: "" };
      return guarded(
        "routeIntent",
        {
          model,
          max_tokens: ROUTE_MAX_TOKENS,
          output_config: { effort: "low" },
          system: ROUTE_SYSTEM,
          tools: [ROUTE_TOOL],
          messages: [{ role: "user", content: routeMessage(transcript, knownPeople) }],
        },
        (response) => readIntent(response, transcript),
        () => fallback.routeIntent(input),
      );
    },

    async planFollowUp(input) {
      return guarded(
        "planFollowUp",
        {
          model,
          max_tokens: FOLLOW_UP_MAX_TOKENS,
          output_config: { effort: "low" },
          system: FOLLOW_UP_SYSTEM,
          tools: [FOLLOW_UP_TOOL],
          messages: [{ role: "user", content: followUpMessage(input) }],
        },
        (response) => readFollowUp(response, input.now),
        () => fallback.planFollowUp(input),
        followUpTimeoutMs,
      );
    },

    async writeBrief(input) {
      return guarded(
        "writeBrief",
        {
          model: briefModel,
          max_tokens: BRIEF_MAX_TOKENS,
          output_config: { effort: "low" },
          system: BRIEF_SYSTEM,
          tools: [BRIEF_TOOL],
          messages: [{ role: "user", content: briefMessage(input) }],
        },
        (response) => readBrief(response, input),
        () => fallback.writeBrief(input),
        briefTimeoutMs,
      );
    },

    // Answers that fail are none, and the brief goes out without them.
    async prepareAnswers(input) {
      const outcome = await attempt(
        {
          model: briefModel,
          max_tokens: BRIEF_MAX_TOKENS,
          output_config: { effort: "low" },
          system: IF_ASKED_SYSTEM,
          tools: [IF_ASKED_TOOL],
          messages: [{ role: "user", content: briefMessage(input) }],
        },
        (response) => {
          const call = toolInput(response, IF_ASKED_TOOL_NAME);
          return call.ok ? readIfAskedAnswer(call.value, `${IF_ASKED_TOOL_NAME} input`) : call;
        },
        briefTimeoutMs,
      );
      if (outcome.ok) return outcome.value;
      console.warn(`[relay] llm prepareAnswers failed: ${outcome.reason}`);
      return [];
    },

    // A cue that fails is no cue: an old one would arrive too late to use.
    async cue(input) {
      const outcome = await attempt(
        {
          model,
          max_tokens: CUE_MAX_TOKENS,
          output_config: { effort: "low" },
          system: cueSystem(input),
          messages: [{ role: "user", content: cueUserMessage(input) }],
        },
        readCue,
        cueTimeoutMs,
      );
      if (outcome.ok) return outcome.value;
      console.warn(`[relay] llm cue failed: ${outcome.reason}`);
      return null;
    },

    async debrief(input) {
      return guarded(
        "debrief",
        {
          model: briefModel,
          max_tokens: DEBRIEF_MAX_TOKENS,
          output_config: { effort: "low" },
          system: DEBRIEF_SYSTEM,
          tools: [DEBRIEF_TOOL],
          messages: [{ role: "user", content: debriefMessage(input) }],
        },
        (response) => readDebrief(response, input),
        () => fallback.debrief(input),
        debriefTimeoutMs,
      );
    },
  };
}
