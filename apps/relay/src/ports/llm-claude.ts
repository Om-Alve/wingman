import type Anthropic from "@anthropic-ai/sdk";
import {
  type ContactDossier,
  type Intent,
  IntentSchema,
  IsoDateTimeSchema,
} from "@backchannel/shared";
import { z } from "zod";
import { weekdayName, zonedIso } from "../time-zone";
import type { DraftInput, FollowUpDraft, FollowUpInput, KnownPerson, LlmPort } from "./llm";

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
  fallback: LlmPort;
  timeoutMs?: number;
};

type Outcome<T> = { ok: true; value: T } | { ok: false; reason: string };

type Method = keyof LlmPort;

export const ROUTE_TOOL_NAME = "route_intent";
export const FOLLOW_UP_TOOL_NAME = "plan_follow_up";

const DEFAULT_TIMEOUT_MS = 4_000;
const ROUTE_MAX_TOKENS = 300;
// Drafts keep adaptive thinking, and thinking tokens count toward max_tokens.
const DRAFT_MAX_TOKENS = 1_000;
const OPT_IN_MAX_CHARS = 140;
const INTRO_MAX_CHARS = 400;
const FOLLOW_UP_MAX_TOKENS = 600;
const FOLLOW_UP_MESSAGE_MAX_CHARS = 400;
const FOLLOW_UP_NOTE_MAX_CHARS = 200;
const ELLIPSIS = "...";

const ROUTE_SYSTEM = [
  "You route one spoken command from someone wearing smart glasses at a networking event.",
  "Pick LOOKUP when they name or describe one person.",
  "Pick WARM_INTRO when they want two people connected.",
  "Pick FOLLOW_UP when they want something sent or scheduled after a conversation.",
  "Pick UNKNOWN when it is none of these.",
  "Speech recognition mangles names. When a name or description plausibly means a known person, use that person's full name exactly as listed.",
  "Keep context and asks short and in the wearer's words.",
  "Never invent people.",
].join(" ");

const ROUTE_TOOL: Anthropic.Tool = {
  name: ROUTE_TOOL_NAME,
  description: "Record what the wearer asked for.",
  input_schema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["LOOKUP", "WARM_INTRO", "FOLLOW_UP", "UNKNOWN"],
        description: "What the wearer asked for.",
      },
      query: {
        type: "string",
        description:
          "LOOKUP only. The known person's full name, or the wearer's words when no known person matches.",
      },
      personA: {
        type: "string",
        description:
          "WARM_INTRO only. The person being introduced, the first one named in 'intro A to B'.",
      },
      personB: {
        type: "string",
        description:
          "WARM_INTRO only. The person A is introduced to. They are asked to opt in first.",
      },
      context: {
        type: "string",
        description:
          "WARM_INTRO only. Why they should meet, in a few of the wearer's words. 'a quick intro' when no reason is given.",
      },
      person: {
        type: "string",
        description: "FOLLOW_UP only. The person to follow up with.",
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

const OPT_IN_SYSTEM = [
  "You write a Telegram message that a networking assistant sends for its user.",
  "Write one question to person B asking whether they want an introduction to person A.",
  "Name person A and their company, and give the reason.",
  `At most ${OPT_IN_MAX_CHARS} characters. No greeting, no emojis, no markdown.`,
  "Reply with the message only.",
].join(" ");

const INTRO_SYSTEM = [
  "You write a Telegram message that introduces two people who both agreed to meet.",
  "Write two or three sentences addressed to both people by first name.",
  "Say who each person is and why they should talk.",
  `At most ${INTRO_MAX_CHARS} characters. No emojis, no markdown.`,
  "Reply with the message only.",
].join(" ");

const FOLLOW_UP_SYSTEM = [
  "You plan the follow-up after someone wearing smart glasses met a person at a networking event.",
  "Write the Telegram message the wearer sends that person: thank them by first name, then cover each ask in one short sentence.",
  "When an ask mentions the deck and a deck URL is given, include the URL.",
  `The message is at most ${FOLLOW_UP_MESSAGE_MAX_CHARS} characters. No emojis, no markdown.`,
  `Write a one-line CRM note of the asks, at most ${FOLLOW_UP_NOTE_MAX_CHARS} characters.`,
  "Set meeting only when an ask names a day and a time: the next such time after now in the wearer's time zone, 30 minutes long, as ISO 8601 with that zone's offset.",
  "An hour from 1 to 7 with no am or pm means the afternoon.",
  "Title the meeting 'Coffee with <first name>' when the ask mentions coffee, else 'Meet <first name>'.",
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

const WRAPPING_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
];

function stripWrappingQuotes(text: string): string {
  if (text.length < 2) return text;
  const wrapped = WRAPPING_QUOTES.some(
    ([open, close]) => text.startsWith(open) && text.endsWith(close),
  );
  return wrapped ? text.slice(1, -1) : text;
}

export function tidy(text: string, maxChars: number): string {
  const flat = stripWrappingQuotes(text.trim().replace(/\s+/g, " ")).trim();
  if (flat.length <= maxChars) return flat;
  const limit = maxChars - ELLIPSIS.length;
  const lastSpace = flat.lastIndexOf(" ", limit);
  return `${flat.slice(0, lastSpace > 0 ? lastSpace : limit).trimEnd()}${ELLIPSIS}`;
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

function draftMessage({ personA, personB, context }: DraftInput): string {
  return [
    describePerson("Person A", personA),
    describePerson("Person B", personB),
    `Reason: ${context}`,
  ].join("\n");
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

function readIntent(response: MessagesResponse, transcript: string): Outcome<Intent> {
  const call = response.content.find(
    (block) => block.type === "tool_use" && block.name === ROUTE_TOOL_NAME,
  );
  if (call === undefined) {
    return fail(`no ${ROUTE_TOOL_NAME} tool call (stop reason ${response.stop_reason})`);
  }
  const { input } = call;
  const parsed = IntentSchema.safeParse(
    typeof input === "object" && input !== null ? { ...input, transcript } : input,
  );
  return parsed.success ? ok(parsed.data) : fail(`${ROUTE_TOOL_NAME} input failed the schema`);
}

function readText(response: MessagesResponse, maxChars: number): Outcome<string> {
  if (response.stop_reason !== "end_turn") return fail(`stop reason ${response.stop_reason}`);
  const text = tidy(
    response.content
      .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
      .join(" "),
    maxChars,
  );
  return text === "" ? fail("no text") : ok(text);
}

function readFollowUp(response: MessagesResponse, now: Date): Outcome<FollowUpDraft> {
  const call = response.content.find(
    (block) => block.type === "tool_use" && block.name === FOLLOW_UP_TOOL_NAME,
  );
  if (call === undefined) {
    return fail(`no ${FOLLOW_UP_TOOL_NAME} tool call (stop reason ${response.stop_reason})`);
  }
  const parsed = FollowUpToolInputSchema.safeParse(call.input);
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
  const { client, model, fallback, timeoutMs = DEFAULT_TIMEOUT_MS } = options;

  async function guarded<T>(
    method: Method,
    request: MessagesRequest,
    read: (response: MessagesResponse) => Outcome<T>,
    useFallback: () => Promise<T>,
  ): Promise<T> {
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
    if (outcome.ok) return outcome.value;
    console.warn(`[relay] llm ${method} fell back to rules: ${outcome.reason}`);
    return useFallback();
  }

  function draftRequest(system: string, input: DraftInput): MessagesRequest {
    return {
      model,
      max_tokens: DRAFT_MAX_TOKENS,
      output_config: { effort: "low" },
      system,
      messages: [{ role: "user", content: draftMessage(input) }],
    };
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
          system: ROUTE_SYSTEM,
          tools: [ROUTE_TOOL],
          tool_choice: { type: "tool", name: ROUTE_TOOL_NAME },
          messages: [{ role: "user", content: routeMessage(transcript, knownPeople) }],
        },
        (response) => readIntent(response, transcript),
        () => fallback.routeIntent(input),
      );
    },

    async draftOptIn(input) {
      return guarded(
        "draftOptIn",
        draftRequest(OPT_IN_SYSTEM, input),
        (response) => readText(response, OPT_IN_MAX_CHARS),
        () => fallback.draftOptIn(input),
      );
    },

    async draftIntro(input) {
      return guarded(
        "draftIntro",
        draftRequest(INTRO_SYSTEM, input),
        (response) => readText(response, INTRO_MAX_CHARS),
        () => fallback.draftIntro(input),
      );
    },

    async planFollowUp(input) {
      return guarded(
        "planFollowUp",
        {
          model,
          max_tokens: FOLLOW_UP_MAX_TOKENS,
          system: FOLLOW_UP_SYSTEM,
          tools: [FOLLOW_UP_TOOL],
          tool_choice: { type: "tool", name: FOLLOW_UP_TOOL_NAME },
          messages: [{ role: "user", content: followUpMessage(input) }],
        },
        (response) => readFollowUp(response, input.now),
        () => fallback.planFollowUp(input),
      );
    },
  };
}
