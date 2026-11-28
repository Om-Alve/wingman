import { z } from "zod";
import type { BriefInput } from "../briefs/draft";
import {
  BRIEF_INSTRUCTIONS,
  BRIEF_JSON_SCHEMA,
  type BriefReading,
  briefMessage,
  readBriefAnswer,
} from "../briefs/prompt";
import { type CueAnswer, type CueInput, cueSystem, cueUserMessage, parseCueAnswer } from "./cue";
import { type Fetch, postForText, postJson, type Reading, warmSockets } from "./fetch";
import type { LlmPort } from "./llm";

// How each OpenAI-compatible host takes its key, and what it needs in every request.
type Dialect = {
  headers: (apiKey: string) => Record<string, string>;
  body: Record<string, unknown>;
};

const DIALECTS = {
  azure: { headers: (apiKey) => ({ "api-key": apiKey }), body: {} },
  // Groq's raw format writes <think> text into the answer the parsers read. Hidden drops the
  // reasoning even when an effort above none turns it on.
  groq: {
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    body: { reasoning_format: "hidden" },
  },
} as const satisfies Record<string, Dialect>;

export type OpenAiCompatDialect = keyof typeof DIALECTS;

export type OpenAiCompatCueOptions = {
  dialect: OpenAiCompatDialect;
  baseUrl: string;
  apiKey: string;
  model: string;
  // Sent only when not empty. "none" turns reasoning off on models that accept it.
  reasoningEffort: string;
  fetchImpl: Fetch;
  timeoutMs?: number;
};

export type CueFunction = (input: CueInput) => Promise<CueAnswer | null>;

const DEFAULT_TIMEOUT_MS = 5_000;
// A cue is a WHO line and one short line. The cap only bounds a model that rambles or reasons;
// reasoning tokens count toward it, so only a model with reasoning off gets the tight one.
const MAX_COMPLETION_TOKENS = 400;
const NO_REASONING_MAX_COMPLETION_TOKENS = 64;

const ResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
});

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

// The answer is asked for as a stream and read whole. Measured on Nov 28 with luna-hermes, 24
// pairs of the same request on kept connections: the streamed answer was complete 0.94 s after
// the request on average (0.95 s median, 1.02 s 90th percentile), the unstreamed one 1.31 s
// (1.26 s, 1.76 s).
export function cueRequestBody(
  dialect: OpenAiCompatDialect,
  model: string,
  reasoningEffort: string,
  input: CueInput,
): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: "system", content: cueSystem(input) },
      { role: "user", content: cueUserMessage(input) },
    ],
    max_completion_tokens:
      reasoningEffort === "none" ? NO_REASONING_MAX_COMPLETION_TOKENS : MAX_COMPLETION_TOKENS,
    stream: true,
    ...(reasoningEffort === "" ? {} : { reasoning_effort: reasoningEffort }),
    ...DIALECTS[dialect].body,
  };
}

const ChunkSchema = z.object({
  choices: z.array(z.object({ delta: z.object({ content: z.string().nullish() }).optional() })),
});

const STREAM_DATA = /^data:\s*(.*)$/;
const STREAM_DONE = "[DONE]";

// The text of a streamed chat completion: the content of every chunk, in order. Null when a
// chunk cannot be read, or there is none. Hosts send chunks with no choice, which carry no text.
export function streamedContent(body: string): string | null {
  const chunks = body.split(/\r?\n/).flatMap((line) => {
    const data = STREAM_DATA.exec(line)?.[1]?.trim();
    return data === undefined || data === "" || data === STREAM_DONE ? [] : [data];
  });
  if (chunks.length === 0) return null;
  let content = "";
  for (const chunk of chunks) {
    const parsed = ChunkSchema.safeParse(JSON.parse(chunk));
    if (!parsed.success) return null;
    content += parsed.data.choices[0]?.delta?.content ?? "";
  }
  return content;
}

// One chat completion, read from the first choice's text.
function complete<T>(
  {
    dialect,
    apiKey,
    fetchImpl,
  }: { dialect: OpenAiCompatDialect; apiKey: string; fetchImpl: Fetch },
  url: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  read: (content: string) => Reading<T>,
): Promise<Reading<T>> {
  return postJson(
    fetchImpl,
    url,
    { headers: DIALECTS[dialect].headers(apiKey), body, timeoutMs },
    (answer) => {
      const parsed = ResponseSchema.safeParse(answer);
      if (!parsed.success) return { ok: false, reason: "response failed the schema" };
      return read(parsed.data.choices[0]?.message.content ?? "");
    },
  );
}

export function createOpenAiCompatCue(options: OpenAiCompatCueOptions): CueFunction {
  const { dialect, model, reasoningEffort } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = chatCompletionsUrl(options.baseUrl);

  return async (input) => {
    const outcome = await postForText(
      options.fetchImpl,
      url,
      {
        headers: DIALECTS[dialect].headers(options.apiKey),
        body: cueRequestBody(dialect, model, reasoningEffort, input),
        timeoutMs,
      },
      (body): Reading<CueAnswer> => {
        const content = streamedContent(body);
        if (content === null) return { ok: false, reason: "response failed the schema" };
        const answer = parseCueAnswer(content);
        return answer === null
          ? { ok: false, reason: "unparseable answer" }
          : { ok: true, value: answer };
      },
    );
    if (outcome.ok) return outcome.value;
    console.warn(`[relay] cue model ${model} failed: ${outcome.reason}`);
    return null;
  };
}

// A request for a line can start while another still runs, so two connections are opened.
const CUE_WARM_SOCKETS = 2;

// The cue model as the live coach holds it. Measured on Nov 28 with luna-hermes: a request on a
// new connection took 1.8 to 2.0 s against 0.9 to 1.5 s on a kept one, and a kept connection was
// still fast after 90 idle seconds, so opening them when a conversation starts covers its first
// cue. fetchImpl must keep its connections for the warm-up to help.
export function createOpenAiCompatCuePort(
  options: OpenAiCompatCueOptions,
): Required<Pick<LlmPort, "cue" | "warmCue">> {
  return {
    cue: createOpenAiCompatCue(options),
    warmCue: () => warmSockets(options.fetchImpl, options.baseUrl, CUE_WARM_SOCKETS),
  };
}

export type OpenAiCompatBriefOptions = {
  dialect: OpenAiCompatDialect;
  baseUrl: string;
  apiKey: string;
  model: string;
  // Sent only when not empty.
  reasoningEffort: string;
  fetchImpl: typeof fetch;
  // Writes the brief when the model fails, times out, or answers something the reader refuses.
  fallback: Pick<LlmPort, "writeBrief">;
  timeoutMs?: number;
};

// Measured on Nov 26 with luna-hermes: 13 to 22 s at low effort, 5 s with reasoning off.
const DEFAULT_BRIEF_TIMEOUT_MS = 30_000;
// Reasoning tokens count toward the cap, and a brief is about 300 tokens of JSON.
const BRIEF_MAX_COMPLETION_TOKENS = 4_000;
const BRIEF_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: { name: "brief", schema: BRIEF_JSON_SCHEMA },
} as const;

// Of a JSON schema response format, a forced tool call, and JSON in plain text, all three
// answered on this deployment; the response format came first and needs no extra prompt.
export function briefRequestBody(
  dialect: OpenAiCompatDialect,
  model: string,
  reasoningEffort: string,
  input: BriefInput,
): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: "system", content: BRIEF_INSTRUCTIONS },
      { role: "user", content: briefMessage(input) },
    ],
    response_format: BRIEF_RESPONSE_FORMAT,
    max_completion_tokens: BRIEF_MAX_COMPLETION_TOKENS,
    ...(reasoningEffort === "" ? {} : { reasoning_effort: reasoningEffort }),
    ...DIALECTS[dialect].body,
  };
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export function createOpenAiCompatBrief(options: OpenAiCompatBriefOptions): LlmPort["writeBrief"] {
  const { dialect, model, reasoningEffort, fallback } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_BRIEF_TIMEOUT_MS;
  const url = chatCompletionsUrl(options.baseUrl);

  return async (input) => {
    const reading = await complete(
      options,
      url,
      briefRequestBody(dialect, model, reasoningEffort, input),
      timeoutMs,
      (content): BriefReading => {
        const answer = parseJson(content);
        if (!answer.ok) return { ok: false, reason: "the brief is not JSON" };
        return readBriefAnswer(answer.value, input, "the brief");
      },
    );
    if (reading.ok) return reading.value;
    console.warn(`[relay] brief model ${model} fell back to rules: ${reading.reason}`);
    return fallback.writeBrief(input);
  };
}
