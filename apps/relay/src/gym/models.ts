import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { MessagesClient } from "../ports/llm-claude";
import { chatCompletionsUrl } from "../ports/llm-openai";

export type CallKind = "people" | "cue" | "decider" | "judge" | "generate";

export type CallCounter = Record<CallKind, number>;

export function newCallCounter(): CallCounter {
  return { people: 0, cue: 0, decider: 0, judge: 0, generate: 0 };
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type LunaClient = {
  baseUrl: string;
  apiKey: string;
  model: string;
  calls: CallCounter;
};

export type ChatRequest = {
  kind: CallKind;
  messages: ChatMessage[];
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  maxTokens: number;
  reasoningEffort: string;
  timeoutMs: number;
};

const ChatResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
});

const MAX_ATTEMPTS = 6;
const BASE_BACKOFF_MS = 2_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ModelError extends Error {}

function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function backoffMs(attempt: number, retryAfter: string | null): number {
  const stated = retryAfter === null ? Number.NaN : Number(retryAfter) * 1000;
  if (Number.isFinite(stated) && stated > 0) return Math.min(stated, 60_000);
  return BASE_BACKOFF_MS * 2 ** attempt * (0.75 + Math.random() / 2);
}

// One chat completion, retried with backoff on rate limits, server errors, and timeouts.
export async function chat(client: LunaClient, request: ChatRequest): Promise<string> {
  const body = {
    model: client.model,
    messages: request.messages,
    max_completion_tokens: request.maxTokens,
    ...(request.reasoningEffort === "" ? {} : { reasoning_effort: request.reasoningEffort }),
    ...(request.jsonSchema === undefined
      ? {}
      : { response_format: { type: "json_schema", json_schema: request.jsonSchema } }),
  };
  let lastProblem = "no attempt";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    client.calls[request.kind]++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const outcome = await fetch(chatCompletionsUrl(client.baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": client.apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    }).then(
      async (response) => ({ response, json: response.ok ? await response.json() : null }),
      (error: unknown) => ({ error }),
    );
    clearTimeout(timer);
    if ("error" in outcome) {
      lastProblem = controller.signal.aborted ? "timed out" : "request failed";
      await sleep(backoffMs(attempt, null));
      continue;
    }
    const { response, json } = outcome;
    if (!response.ok) {
      lastProblem = `HTTP ${response.status}`;
      if (!retryable(response.status)) break;
      await sleep(backoffMs(attempt, response.headers.get("retry-after")));
      continue;
    }
    const parsed = ChatResponseSchema.safeParse(json);
    if (!parsed.success) throw new ModelError("chat response failed the schema");
    return parsed.data.choices[0]?.message.content ?? "";
  }
  throw new ModelError(`chat failed: ${lastProblem}`);
}

export type ClaudeJudgeClient = {
  client: MessagesClient;
  model: string;
  calls: CallCounter;
};

function statusOf(error: unknown): number | null {
  return error instanceof Error && "status" in error && typeof error.status === "number"
    ? error.status
    : null;
}

// One structured Claude call. The deployed model rejects a forced tool_choice, so the system
// prompt asks for the tool and a reply without it counts as a failure and is retried.
export async function claudeTool(
  judge: ClaudeJudgeClient,
  request: {
    system: string;
    user: string;
    tool: Anthropic.Tool;
    maxTokens: number;
    timeoutMs: number;
  },
): Promise<unknown> {
  let lastProblem = "no attempt";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    judge.calls.judge++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const outcome = await judge.client.messages
      .create(
        {
          model: judge.model,
          max_tokens: request.maxTokens,
          output_config: { effort: "low" },
          system: request.system,
          tools: [request.tool],
          messages: [{ role: "user", content: request.user }],
        },
        { signal: controller.signal },
      )
      .then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      );
    clearTimeout(timer);
    if ("error" in outcome) {
      const status = statusOf(outcome.error);
      lastProblem = status === null ? "request failed" : `HTTP ${status}`;
      if (status !== null && !retryable(status)) break;
      await sleep(backoffMs(attempt, null));
      continue;
    }
    const call = outcome.response.content.find(
      (block) => block.type === "tool_use" && block.name === request.tool.name,
    );
    if (call !== undefined) return call.input;
    lastProblem = `no tool call (stop reason ${outcome.response.stop_reason})`;
  }
  throw new ModelError(`judge failed: ${lastProblem}`);
}
