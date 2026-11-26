import { z } from "zod";
import type { BriefInput } from "../briefs/draft";
import {
  BRIEF_INSTRUCTIONS,
  BRIEF_JSON_SCHEMA,
  type BriefReading,
  briefMessage,
  readBriefAnswer,
} from "../briefs/prompt";
import { CUE_SYSTEM, type CueDraft, type CueInput, cueUserMessage, parseCueLine } from "./cue";
import type { LlmPort } from "./llm";

export type OpenAiCompatCueOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  // Sent only when not empty. "none" turns reasoning off on models that accept it.
  reasoningEffort: string;
  fetchImpl: typeof fetch;
  timeoutMs?: number;
};

export type CueFunction = (input: CueInput) => Promise<CueDraft | null>;

const DEFAULT_TIMEOUT_MS = 5_000;
// A cue is one short line. The cap only bounds a model that rambles or reasons.
const MAX_COMPLETION_TOKENS = 400;

const ResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
});

type Outcome = { ok: true; cue: CueDraft | null } | { ok: false; reason: string };

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

export function cueRequestBody(
  model: string,
  reasoningEffort: string,
  input: CueInput,
): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: "system", content: CUE_SYSTEM },
      { role: "user", content: cueUserMessage(input) },
    ],
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    ...(reasoningEffort === "" ? {} : { reasoning_effort: reasoningEffort }),
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

export function createOpenAiCompatCue(options: OpenAiCompatCueOptions): CueFunction {
  const { apiKey, model, reasoningEffort, fetchImpl } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = chatCompletionsUrl(options.baseUrl);

  async function request(input: CueInput, signal: AbortSignal): Promise<Outcome> {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      body: JSON.stringify(cueRequestBody(model, reasoningEffort, input)),
      signal,
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    const parsed = ResponseSchema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, reason: "response failed the schema" };
    const line = parseCueLine(parsed.data.choices[0]?.message.content ?? "");
    if (line === null) return { ok: false, reason: "unparseable answer" };
    return { ok: true, cue: line.type === "none" ? null : line.cue };
  }

  return async (input) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const outcome = await request(input, controller.signal).catch(
      (error: unknown): Outcome => ({
        ok: false,
        reason: controller.signal.aborted
          ? `timed out after ${timeoutMs} ms`
          : `request failed: ${describeError(error)}`,
      }),
    );
    clearTimeout(timer);
    if (outcome.ok) return outcome.cue;
    console.warn(`[relay] cue model ${model} failed: ${outcome.reason}`);
    return null;
  };
}

export type OpenAiCompatBriefOptions = {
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
  const { apiKey, model, reasoningEffort, fetchImpl, fallback } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_BRIEF_TIMEOUT_MS;
  const url = chatCompletionsUrl(options.baseUrl);

  async function request(input: BriefInput, signal: AbortSignal): Promise<BriefReading> {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      body: JSON.stringify(briefRequestBody(model, reasoningEffort, input)),
      signal,
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    const parsed = ResponseSchema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, reason: "response failed the schema" };
    const answer = parseJson(parsed.data.choices[0]?.message.content ?? "");
    if (!answer.ok) return { ok: false, reason: "the brief is not JSON" };
    return readBriefAnswer(answer.value, input, "the brief");
  }

  return async (input) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const reading = await request(input, controller.signal).catch(
      (error: unknown): BriefReading => ({
        ok: false,
        reason: controller.signal.aborted
          ? `timed out after ${timeoutMs} ms`
          : `request failed: ${describeError(error)}`,
      }),
    );
    clearTimeout(timer);
    if (reading.ok) return reading.value;
    console.warn(`[relay] brief model ${model} fell back to rules: ${reading.reason}`);
    return fallback.writeBrief(input);
  };
}
