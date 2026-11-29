import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createLiveService, type LiveDeps, type LiveService, type LiveSink } from "../live/service";
import type { SttPort } from "../ports/stt";

// A trace is a development aid for finding out why the coach did what it did. It writes what the
// relay heard, decided, wrote, and showed, with the words, to a local file, one JSON object a
// line. It is the one place outside the wearer's Notion that words said reach, so it is off
// unless TRACE_FILE names the file, and the config allows that only with dev routes on.

// t on each line is milliseconds since the trace began.
export type Trace = (type: string, fields?: object) => void;

export function fileTrace(file: string, now: () => Date): Trace {
  mkdirSync(dirname(file), { recursive: true });
  const startedMs = now().getTime();
  const write = (line: object) => appendFileSync(file, `${JSON.stringify(line)}\n`);
  write({ t: 0, type: "trace", startedAt: now().toISOString() });
  return (type, fields = {}) => write({ t: now().getTime() - startedMs, type, ...fields });
}

// Every segment the recogniser reports, interim ones too, and the text of each spoken command.
export function tracedStt(stt: SttPort, trace: Trace): SttPort {
  return {
    open(options) {
      const stream = stt.open(options);
      return {
        write: (pcm) => stream.write(pcm),
        abort: () => stream.abort(),
        async finish() {
          const text = await stream.finish();
          trace("command", { text });
          return text;
        },
      };
    },
    openLive: (options) =>
      stt.openLive({
        ...options,
        onSegment(segment) {
          trace("segment", segment);
          options.onSegment(segment);
        },
        onError(error) {
          trace("stt_error", { message: error.message });
          options.onError(error);
        },
      }),
  };
}

// A live service that also traces each answer of the decider and the cue model with how long it
// took, each plan, dropped cue, and outcome, every message sent to the lens, and the settled
// turns once the conversation is taken for its debrief.
export function createTracedLiveService(deps: LiveDeps, trace: Trace): LiveService {
  async function timed<T>(type: string, asked: object, work: Promise<T>): Promise<T> {
    const startedMs = deps.nowMs();
    const took = () => ({ ...asked, ms: deps.nowMs() - startedMs });
    try {
      const answer = await work;
      trace(type, { ...took(), answer });
      return answer;
    } catch (cause) {
      trace(type, { ...took(), failed: cause instanceof Error ? cause.message : String(cause) });
      throw cause;
    }
  }

  const { decider, llm } = deps;
  const live = createLiveService({
    ...deps,
    llm: {
      cue: (input) =>
        timed(
          "cue_written",
          {
            about: input.turns.at(-1)?.text ?? null,
            theirs: input.theirs === true,
            askNow: input.askNow === true,
            avoid: input.avoid,
          },
          llm.cue(input),
        ),
      warmCue: () => llm.warmCue?.(),
    },
    ...(decider === undefined
      ? {}
      : {
          decider: {
            decide: (input) => timed("decision", { latest: input.latest }, decider.decide(input)),
            match: (input) =>
              timed(
                "match",
                { latest: input.latest, questions: input.prepared.map((item) => item.question) },
                decider.match(input),
              ),
            warm: () => decider.warm(),
          },
        }),
    onDropped(dropped) {
      trace("dropped", dropped);
      deps.onDropped?.(dropped);
    },
    onOutcome(outcome) {
      trace("outcome", outcome);
      deps.onOutcome?.(outcome);
    },
    onPlan(turn, plan) {
      trace("plan", { turn, plan });
      deps.onPlan?.(turn, plan);
    },
  });

  // The service knows a session by its sink, so each sink keeps the one wrapper it was given.
  const wrappers = new WeakMap<LiveSink, LiveSink>();
  function traced(sink: LiveSink): LiveSink {
    const known = wrappers.get(sink);
    if (known !== undefined) return known;
    const wrapper: LiveSink = {
      send(message) {
        trace("lens", { message });
        sink.send(message);
      },
    };
    wrappers.set(sink, wrapper);
    return wrapper;
  }

  return {
    start(uid, briefId, sink) {
      const started = live.start(uid, briefId, traced(sink));
      trace("start", {
        ...started,
        brief: briefId === null ? null : deps.briefs.get(uid, briefId),
      });
      return started;
    },
    write: (uid, pcm, role) => live.write(uid, pcm, role),
    stop(uid) {
      const conversationId = live.stop(uid);
      trace("stop", { conversationId });
      return conversationId;
    },
    detach: (uid, sink) => live.detach(uid, traced(sink)),
    takeEnded(uid, conversationId) {
      const conversation = live.takeEnded(uid, conversationId);
      if (conversation !== null) {
        trace("ended", { conversationId, turns: conversation.turns, cues: conversation.cues });
      }
      return conversation;
    },
  };
}
