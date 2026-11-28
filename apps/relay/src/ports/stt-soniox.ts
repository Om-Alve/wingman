import { WebSocket } from "ws";
import { z } from "zod";
import {
  type AudioSocket,
  driveAudioSocket,
  type LiveOptions,
  type SegmentSpan,
  type SttPort,
} from "./stt";

export const SONIOX_URL = "wss://stt-rt.soniox.com/transcribe-websocket";

export type SonioxOptions = {
  apiKey: string;
  model: string;
  url?: string;
  closeTimeoutMs?: number;
  keepAliveMs?: number;
};

// Endpoint detection ends a turn with <end>; a manual finalize adds <fin>.
const END_TOKEN = "<end>";
const MARKERS = new Set([END_TOKEN, "<fin>"]);

// The key goes in the Authorization header: from 15 January 2027 Soniox refuses a stream whose
// key comes only in this request.
export function sonioxStartRequest(
  model: string,
  hints: readonly string[],
  live: boolean,
): Record<string, unknown> {
  return {
    model,
    audio_format: "pcm_s16le",
    sample_rate: 16_000,
    num_channels: 1,
    enable_speaker_diarization: live,
    enable_endpoint_detection: live,
    ...(hints.length === 0 ? {} : { context: { terms: [...hints] } }),
  };
}

const TokenSchema = z.object({
  text: z.string(),
  is_final: z.boolean().catch(false),
  speaker: z.union([z.string(), z.number()]).optional().catch(undefined),
  start_ms: z.number().optional().catch(undefined),
  end_ms: z.number().optional().catch(undefined),
});
type Token = z.infer<typeof TokenSchema>;

const ResponseSchema = z.object({
  tokens: z.array(TokenSchema).catch([]),
  finished: z.boolean().optional().catch(undefined),
  error_code: z.number().optional().catch(undefined),
  error_type: z.string().optional().catch(undefined),
  error_message: z.string().optional().catch(undefined),
});
type Response = z.infer<typeof ResponseSchema>;

function parseResponse(text: string): Response | null {
  try {
    const parsed = ResponseSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Soniox labels speakers "1", "2", and so on.
export function speakerOf(label: string | number | undefined): number | null {
  if (typeof label === "number") return Number.isInteger(label) ? label : null;
  const digits = label?.match(/\d+/)?.[0];
  return digits === undefined ? null : Number.parseInt(digits, 10);
}

// Tokens are pieces of words that carry their own leading space, so they join with nothing.
function textOf(tokens: readonly Token[]): string {
  return tokens
    .map((token) => token.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

type Run = { speaker: number | null; text: string; span?: SegmentSpan };

function spanOf(tokens: readonly Token[]): SegmentSpan | null {
  const startMs = tokens[0]?.start_ms;
  const endMs = tokens.at(-1)?.end_ms;
  return startMs === undefined || endMs === undefined
    ? null
    : { startSec: startMs / 1000, endSec: endMs / 1000 };
}

// Consecutive tokens from one speaker form one run.
function runsOf(tokens: readonly Token[]): Run[] {
  const groups: Array<{ speaker: number | null; tokens: Token[] }> = [];
  for (const token of tokens) {
    const speaker = speakerOf(token.speaker);
    const last = groups.at(-1);
    if (last !== undefined && last.speaker === speaker) last.tokens.push(token);
    else groups.push({ speaker, tokens: [token] });
  }
  return groups.flatMap(({ speaker, tokens: spoken }) => {
    const text = textOf(spoken);
    const span = spanOf(spoken);
    if (text === "") return [];
    return [span === null ? { speaker, text } : { speaker, text, span }];
  });
}

type ResolvedOptions = Required<SonioxOptions>;

// Final tokens gather until Soniox ends the turn, so, as with Flux, an interim is the whole
// turn so far, and the turn goes out final, one segment per speaker, when it ends. A turn
// still open when the stream closes ends with it.
function openSoniox(options: ResolvedOptions, live: LiveOptions, diarize: boolean): AudioSocket {
  const { onSegment, onError } = live;
  let finals: Token[] = [];

  function send(runs: readonly Run[], final: boolean): void {
    const last = runs.at(-1);
    for (const run of runs) onSegment({ ...run, final, turnEnd: final && run === last });
  }

  function endTurn(): void {
    send(runsOf(finals), true);
    finals = [];
  }

  function receive(response: Response): void {
    for (const token of response.tokens) {
      if (token.text === END_TOKEN) endTurn();
      else if (token.is_final && !MARKERS.has(token.text)) finals.push(token);
    }
    if (response.finished === true) {
      endTurn();
      return;
    }
    const pending = response.tokens.filter((token) => !token.is_final);
    if (response.tokens.length > 0) send(runsOf([...finals, ...pending]), false);
  }

  const socket = new WebSocket(options.url, {
    headers: { Authorization: `Bearer ${options.apiKey}` },
  });
  const audio = driveAudioSocket(
    socket,
    {
      name: "Soniox",
      start: JSON.stringify(sonioxStartRequest(options.model, live.hints, diarize)),
      keepAlive: JSON.stringify({ type: "keepalive" }),
      keepAliveMs: options.keepAliveMs,
      // An empty text frame ends the stream; an empty binary frame is only empty audio.
      end: "",
      closeTimeoutMs: options.closeTimeoutMs,
    },
    {
      onFailure: onError,
      onText(text) {
        const response = parseResponse(text);
        if (response === null) return;
        if (response.error_code === undefined && response.error_message === undefined) {
          receive(response);
          return;
        }
        const detail =
          response.error_message ?? response.error_type ?? `error ${response.error_code}`;
        audio.abort(new Error(`Soniox: ${detail}`));
      },
    },
  );
  return {
    ...audio,
    async close() {
      await audio.close();
      endTurn();
    },
  };
}

export function createSonioxStt(options: SonioxOptions): SttPort {
  const resolved: ResolvedOptions = {
    apiKey: options.apiKey,
    model: options.model,
    url: options.url ?? SONIOX_URL,
    closeTimeoutMs: options.closeTimeoutMs ?? 3_000,
    // Soniox closes a stream that gets no message for 20 seconds.
    keepAliveMs: options.keepAliveMs ?? 5_000,
  };
  return {
    // A command is one turn, which ends with the stream.
    open({ hints, onInterim }) {
      let heard = "";
      const finals: string[] = [];
      let failure: Error | null = null;
      const stream = openSoniox(
        resolved,
        {
          hints,
          onSegment({ text, final }) {
            if (final) finals.push(text);
            else if (text !== heard) onInterim(text);
            heard = text;
          },
          onError(error) {
            failure = error;
          },
        },
        false,
      );
      return {
        write: stream.write,
        async finish() {
          await stream.close();
          if (failure !== null) throw failure;
          return finals.join(" ");
        },
        abort: () => stream.abort(),
      };
    },
    openLive(live) {
      const { write, close } = openSoniox(resolved, live, true);
      return { write, close };
    },
  };
}
