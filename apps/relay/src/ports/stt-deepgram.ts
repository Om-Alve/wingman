import { type RawData, WebSocket } from "ws";
import { z } from "zod";
import type { SttPort, SttStream } from "./stt";

export const DEEPGRAM_LISTEN_URL = "wss://api.deepgram.com/v1/listen";

export type DeepgramOptions = {
  apiKey: string;
  model: string;
  url?: string;
  finishTimeoutMs?: number;
  keepAliveMs?: number;
};

const FINISH_TIMEOUT_MS = 5_000;
// Deepgram closes a stream that gets neither audio nor KeepAlive for 10 seconds.
const KEEP_ALIVE_MS = 4_000;
const KEYWORD_LIMIT = 100;

const CLOSE_STREAM = JSON.stringify({ type: "CloseStream" });
const KEEP_ALIVE = JSON.stringify({ type: "KeepAlive" });

type HintParameter = "keyterm" | "keywords";

// Nova-3 takes keyterm prompting; Nova-2, Nova, Enhanced, and Base take keywords.
function hintParameter(model: string): HintParameter | null {
  if (model.startsWith("nova-3")) return "keyterm";
  if (/^(nova|enhanced|base)(-|$)/.test(model)) return "keywords";
  return null;
}

// Keywords work best as single uncommon words, at most 100 per request.
function keywordsFrom(hints: readonly string[]): string[] {
  const words = hints.flatMap((hint) => hint.split(/\s+/)).filter((word) => word.length > 0);
  return [...new Set(words)].slice(0, KEYWORD_LIMIT);
}

export function listenUrl(base: string, model: string, hints: readonly string[]): string {
  const url = new URL(base);
  const params = url.searchParams;
  params.set("model", model);
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("channels", "1");
  params.set("interim_results", "true");
  const parameter = hintParameter(model);
  if (parameter === null) return url.toString();
  const values = parameter === "keyterm" ? hints : keywordsFrom(hints);
  if (values.length === 0) return url.toString();
  for (const value of values) params.append(parameter, value);
  // Hints are contact names, so keep them out of Deepgram's usage records.
  params.set("redact_usage", "true");
  return url.toString();
}

const UpstreamMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("Results"),
    is_final: z.boolean().optional(),
    channel: z.object({ alternatives: z.array(z.object({ transcript: z.string() })) }),
  }),
  z.object({ type: z.literal("Error"), description: z.string() }),
]);
type UpstreamMessage = z.infer<typeof UpstreamMessageSchema>;

function parseUpstream(data: RawData): UpstreamMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(data.toString());
  } catch {
    return null;
  }
  const parsed = UpstreamMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

type Outcome = { ok: true } | { ok: false; error: Error };

type Phase =
  | { kind: "connecting"; pending: Uint8Array[]; finishRequested: boolean }
  | { kind: "streaming" }
  | { kind: "finishing" }
  | { kind: "ended"; outcome: Outcome };

function joinSegments(segments: readonly string[]): string {
  return segments.join(" ").replace(/\s+/g, " ").trim();
}

function openDeepgramStream(
  options: Required<DeepgramOptions>,
  hints: readonly string[],
  onInterim: (text: string) => void,
): SttStream {
  const socket = new WebSocket(listenUrl(options.url, options.model, hints), {
    headers: { Authorization: `Token ${options.apiKey}` },
  });
  let phase: Phase = { kind: "connecting", pending: [], finishRequested: false };
  const finals: string[] = [];
  let lastInterim = "";
  let audioSinceKeepAlive = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let resolveEnded: (outcome: Outcome) => void = () => undefined;
  const ended = new Promise<Outcome>((resolve) => {
    resolveEnded = resolve;
  });

  function end(outcome: Outcome): void {
    if (phase.kind === "ended") return;
    phase = { kind: "ended", outcome };
    clearInterval(keepAlive);
    resolveEnded(outcome);
  }

  function closeStream(): void {
    socket.send(CLOSE_STREAM);
    phase = { kind: "finishing" };
  }

  function receive(message: UpstreamMessage): void {
    if (message.type === "Error") {
      end({ ok: false, error: new Error(`Deepgram: ${message.description}`) });
      socket.close();
      return;
    }
    const transcript = message.channel.alternatives[0]?.transcript ?? "";
    if (message.is_final === true) {
      finals.push(transcript);
      return;
    }
    const text = joinSegments([...finals, transcript]);
    if (text === "" || text === lastInterim) return;
    lastInterim = text;
    onInterim(text);
  }

  socket.on("open", () => {
    if (phase.kind !== "connecting") return;
    const { pending, finishRequested } = phase;
    for (const pcm of pending) socket.send(pcm);
    phase = { kind: "streaming" };
    keepAlive = setInterval(() => {
      if (phase.kind === "streaming" && !audioSinceKeepAlive) socket.send(KEEP_ALIVE);
      audioSinceKeepAlive = false;
    }, options.keepAliveMs);
    if (finishRequested) closeStream();
  });
  socket.on("message", (data, isBinary) => {
    if (isBinary || phase.kind === "ended") return;
    const message = parseUpstream(data);
    if (message !== null) receive(message);
  });
  socket.on("error", (error) => end({ ok: false, error: new Error(`Deepgram: ${error.message}`) }));
  socket.on("close", () => end({ ok: true }));

  return {
    write(pcm) {
      if (phase.kind === "connecting") {
        if (!phase.finishRequested) phase.pending.push(pcm);
      } else if (phase.kind === "streaming") {
        socket.send(pcm);
        audioSinceKeepAlive = true;
      }
    },

    async finish() {
      if (phase.kind === "connecting") phase.finishRequested = true;
      if (phase.kind === "streaming") closeStream();
      const timer = setTimeout(() => {
        end({ ok: true });
        socket.terminate();
      }, options.finishTimeoutMs);
      const outcome = await ended;
      clearTimeout(timer);
      if (!outcome.ok) throw outcome.error;
      return joinSegments(finals);
    },

    abort() {
      end({ ok: true });
      socket.close();
    },
  };
}

export function createDeepgramStt(options: DeepgramOptions): SttPort {
  const resolved: Required<DeepgramOptions> = {
    apiKey: options.apiKey,
    model: options.model,
    url: options.url ?? DEEPGRAM_LISTEN_URL,
    finishTimeoutMs: options.finishTimeoutMs ?? FINISH_TIMEOUT_MS,
    keepAliveMs: options.keepAliveMs ?? KEEP_ALIVE_MS,
  };
  return {
    open: ({ hints, onInterim }) => openDeepgramStream(resolved, hints, onInterim),
  };
}
