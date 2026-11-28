import { WebSocket } from "ws";
import { z } from "zod";
import { driveAudioSocket, type LiveSegment, type SegmentSpan, type SttPort } from "./stt";

export const DEEPGRAM_FLUX_URL = "wss://api.deepgram.com/v2/listen";

export type DeepgramFluxOptions = {
  apiKey: string;
  model: string;
  url?: string;
  // Flux ends a turn at this end-of-turn confidence.
  eotThreshold?: number;
  // Flux sends EagerEndOfTurn at this lower confidence, and TurnResumed if speech goes on.
  eagerEotThreshold?: number;
  // Flux ends a turn this long after speech stops, whatever its confidence.
  eotTimeoutMs?: number;
  closeTimeoutMs?: number;
  keepAliveMs?: number;
};

type FluxParameters = Required<
  Pick<DeepgramFluxOptions, "model" | "eotThreshold" | "eagerEotThreshold" | "eotTimeoutMs">
>;

export function isFluxModel(model: string): boolean {
  return model.startsWith("flux-");
}

export function fluxListenUrl(
  base: string,
  { model, eotThreshold, eagerEotThreshold, eotTimeoutMs }: FluxParameters,
  hints: readonly string[],
): string {
  const url = new URL(base);
  const params = url.searchParams;
  params.set("model", model);
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("eot_threshold", String(eotThreshold));
  params.set("eager_eot_threshold", String(eagerEotThreshold));
  params.set("eot_timeout_ms", String(eotTimeoutMs));
  if (hints.length === 0) return url.toString();
  for (const hint of hints) params.append("keyterm", hint);
  // Hints are contact names, so keep them out of Deepgram's usage records.
  params.set("redact_usage", "true");
  return url.toString();
}

// Flux documents some numbers as strings, so either form is read, and a bad one is dropped.
const Seconds = z
  .union([z.number(), z.string()])
  .transform(Number)
  .pipe(z.number().nonnegative())
  .optional()
  .catch(undefined);

const TurnInfoSchema = z.object({
  type: z.literal("TurnInfo"),
  event: z.string(),
  transcript: z.string().catch(""),
  words: z.array(z.object({ start: Seconds, end: Seconds })).catch([]),
  audio_window_start: Seconds,
  audio_window_end: Seconds,
});
type TurnInfo = z.infer<typeof TurnInfoSchema>;

const UpstreamMessageSchema = z.union([
  TurnInfoSchema,
  z.object({
    type: z.enum(["Error", "FatalError"]),
    code: z.string().optional().catch(undefined),
    description: z.string().optional().catch(undefined),
  }),
]);
type UpstreamMessage = z.infer<typeof UpstreamMessageSchema>;

function parseUpstream(text: string): UpstreamMessage | null {
  try {
    const parsed = UpstreamMessageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function spanOf({ words, audio_window_start, audio_window_end }: TurnInfo): SegmentSpan | null {
  const startSec = words[0]?.start ?? audio_window_start;
  const endSec = words.at(-1)?.end ?? audio_window_end;
  return startSec === undefined || endSec === undefined ? null : { startSec, endSec };
}

const EVENTS: Record<
  string,
  Pick<LiveSegment, "final" | "turnEnd" | "eagerTurnEnd" | "turnResumed">
> = {
  StartOfTurn: { final: false, turnEnd: false },
  Update: { final: false, turnEnd: false },
  EagerEndOfTurn: { final: false, turnEnd: false, eagerTurnEnd: true },
  TurnResumed: { final: false, turnEnd: false, turnResumed: true },
  EndOfTurn: { final: true, turnEnd: true },
};

// Flux reports the whole turn so far in every TurnInfo and never diarizes, so each event is
// one segment with no speaker, and only EndOfTurn is final.
function segmentOf(message: TurnInfo): LiveSegment | null {
  const state = EVENTS[message.event];
  const text = message.transcript.trim();
  if (state === undefined || (text === "" && !state.final)) return null;
  const span = spanOf(message);
  return { speaker: null, text, ...state, ...(span === null ? {} : { span }) };
}

// Flux streams conversation turns only, so commands keep the recogniser they had.
export function createDeepgramFluxStt(
  options: DeepgramFluxOptions,
  command: Pick<SttPort, "open">,
): SttPort {
  const parameters: FluxParameters = {
    model: options.model,
    eotThreshold: options.eotThreshold ?? 0.7,
    eagerEotThreshold: options.eagerEotThreshold ?? 0.5,
    eotTimeoutMs: options.eotTimeoutMs ?? 3_000,
  };
  return {
    open: (stream) => command.open(stream),
    openLive({ hints, onSegment, onError }) {
      const url = fluxListenUrl(options.url ?? DEEPGRAM_FLUX_URL, parameters, hints);
      const socket = new WebSocket(url, {
        headers: { Authorization: `Token ${options.apiKey}` },
      });
      const audio = driveAudioSocket(
        socket,
        {
          name: "Deepgram Flux",
          // Flux has no KeepAlive message, so an idle stream gets 80 ms of silence.
          keepAlive: new Uint8Array(2_560),
          keepAliveMs: options.keepAliveMs ?? 4_000,
          end: JSON.stringify({ type: "CloseStream" }),
          closeTimeoutMs: options.closeTimeoutMs ?? 3_000,
        },
        {
          onFailure: onError,
          onText(text) {
            const message = parseUpstream(text);
            if (message === null) return;
            if (message.type !== "TurnInfo") {
              const detail = message.description ?? message.code ?? "unknown error";
              audio.abort(new Error(`Deepgram Flux: ${detail}`));
              return;
            }
            const segment = segmentOf(message);
            if (segment !== null) onSegment(segment);
          },
        },
      );
      return { write: audio.write, close: audio.close };
    },
  };
}
