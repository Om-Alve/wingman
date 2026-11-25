import type Anthropic from "@anthropic-ai/sdk";
import { type ContactDossier, type Intent, IntentSchema } from "@backchannel/shared";
import type { DraftInput, KnownPerson, LlmPort } from "./llm";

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

const DEFAULT_TIMEOUT_MS = 4_000;
const ROUTE_MAX_TOKENS = 300;
// Drafts keep adaptive thinking, and thinking tokens count toward max_tokens.
const DRAFT_MAX_TOKENS = 1_000;
const OPT_IN_MAX_CHARS = 140;
const INTRO_MAX_CHARS = 400;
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
  };
}
