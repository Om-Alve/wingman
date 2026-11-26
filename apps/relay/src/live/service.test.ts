import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WearerProfile } from "../ports/research";
import type { LiveSegment, SttPort } from "../ports/stt";
import { ELENA, TIM_BRIEF } from "../testing";
import { createLiveService, ENDED_KEEP_MS, type LiveService, type LiveSink } from "./service";

const GRACE_MS = 120_000;
const FRAME = new Uint8Array(3200);
const WEARER: WearerProfile = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };

type StubStream = {
  hints: string[];
  frames: number;
  closed: boolean;
  segment(segment: LiveSegment): void;
  fail(message: string): void;
};

let streams: StubStream[];
let live: LiveService;
let nextId: number;

function stubStt(): SttPort {
  return {
    open: () => {
      throw new Error("command mode is not used by live conversations");
    },
    openLive({ hints, onSegment, onError }) {
      const stream: StubStream = {
        hints,
        frames: 0,
        closed: false,
        segment: onSegment,
        fail: (message) => onError(new Error(message)),
      };
      streams.push(stream);
      return {
        write: () => {
          stream.frames++;
        },
        close: async () => {
          stream.closed = true;
        },
      };
    },
  };
}

function recordingSink() {
  const sent: ServerMessage[] = [];
  const sink: LiveSink = { send: (message) => sent.push(message) };
  return { sink, sent };
}

function stream(index: number): StubStream {
  const found = streams[index];
  if (found === undefined) throw new Error(`no stream ${index}`);
  return found;
}

const final = (speaker: number | null, text: string, turnEnd = true): LiveSegment => ({
  speaker,
  text,
  final: true,
  turnEnd,
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-26T10:00:00.000Z") });
  streams = [];
  nextId = 0;
  live = createLiveService({
    stt: stubStt(),
    profile: { wearerProfile: async () => WEARER, playbook: async () => [] },
    briefs: { get: (_uid, briefId) => (briefId === TIM_BRIEF.id ? TIM_BRIEF : null) },
    contacts: { listAll: () => [ELENA] },
    wearerName: () => "Om Alve",
    newId: () => `conv-${++nextId}`,
    nowMs: () => Date.now(),
    config: { resumeGraceMs: GRACE_MS, maxMinutes: 30 },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("live conversation", () => {
  test("start opens a stream with hints and reports a new conversation", async () => {
    const { sink } = recordingSink();
    expect(live.start("u1", TIM_BRIEF.id, sink)).toEqual({
      conversationId: "conv-1",
      resumed: false,
    });
    expect(streams.map((s) => s.hints)).toEqual([
      ["Tim Cook", "Apple", "Om Alve", "Elena Volkova"],
    ]);
  });

  test("segments become heard messages with mapped speakers, and finals become turns", async () => {
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    const s = stream(0);
    s.segment({ speaker: 0, text: "Hi Tim", final: false, turnEnd: false });
    s.segment(final(0, "Hi Tim, I'm Om.", false));
    s.segment(final(0, "I build apps."));
    s.segment(final(1, "Nice to meet you."));
    s.segment(final(null, "  "));
    s.segment(final(1, "", true));
    s.segment(final(null, "Hello?"));

    expect(sent).toEqual([
      { type: "heard", speaker: "me", text: "Hi Tim", final: false },
      { type: "heard", speaker: "me", text: "Hi Tim, I'm Om.", final: true },
      { type: "heard", speaker: "me", text: "I build apps.", final: true },
      { type: "heard", speaker: "them", text: "Nice to meet you.", final: true },
      { type: "heard", speaker: "unknown", text: "Hello?", final: true },
    ]);
    expect(live.stop("u1")).toBe("conv-1");
    const ended = live.takeEnded("u1", "conv-1");
    expect(ended).toMatchObject({
      id: "conv-1",
      uid: "u1",
      briefId: "brief-tim",
      brief: TIM_BRIEF,
      wearer: WEARER,
      state: "ended",
      speakerMap: { wearer: 0 },
      turns: [
        { speaker: "me", text: "Hi Tim, I'm Om. I build apps." },
        { speaker: "them", text: "Nice to meet you." },
        { speaker: "unknown", text: "Hello?" },
      ],
    });
  });

  test("an unknown brief id proceeds without a brief", () => {
    live.start("u1", "brief-missing", recordingSink().sink);
    live.stop("u1");
    expect(live.takeEnded("u1", "conv-1")).toMatchObject({ briefId: "brief-missing", brief: null });
    expect(stream(0).hints).toEqual(["Om Alve", "Elena Volkova"]);
  });

  test("write feeds the open stream, and stop closes it and answers null after", () => {
    live.start("u1", null, recordingSink().sink);
    live.write("u1", FRAME);
    live.write("u1", FRAME);
    live.write("u2", FRAME);

    expect(live.stop("u1")).toBe("conv-1");
    live.write("u1", FRAME);
    expect(live.stop("u1")).toBeNull();
    expect(stream(0)).toMatchObject({ frames: 2, closed: true });
  });

  test("a start inside the grace period resumes the conversation on the new sink", () => {
    const first = recordingSink();
    const second = recordingSink();
    live.start("u1", null, first.sink);
    live.detach("u1", first.sink);
    vi.advanceTimersByTime(GRACE_MS - 1_000);

    expect(live.start("u1", null, second.sink)).toEqual({
      conversationId: "conv-1",
      resumed: true,
    });
    stream(0).segment(final(0, "Back again."));
    vi.advanceTimersByTime(GRACE_MS);

    expect(streams).toHaveLength(1);
    expect(first.sent).toEqual([]);
    expect(second.sent).toEqual([
      { type: "heard", speaker: "me", text: "Back again.", final: true },
    ]);
    expect(live.stop("u1")).toBe("conv-1");
  });

  test("a start from a second socket while the first is attached resumes it there", () => {
    const first = recordingSink();
    const second = recordingSink();
    live.start("u1", null, first.sink);
    expect(live.start("u1", null, second.sink).conversationId).toBe("conv-1");
    live.detach("u1", first.sink);
    vi.advanceTimersByTime(GRACE_MS * 2);
    live.write("u1", FRAME);

    expect(stream(0)).toMatchObject({ frames: 1, closed: false });
  });

  test("a start after the grace period ends the old conversation and starts a new one", () => {
    const { sink } = recordingSink();
    live.start("u1", null, sink);
    vi.advanceTimersByTime(GRACE_MS + 1);

    expect(live.start("u1", null, sink)).toEqual({ conversationId: "conv-2", resumed: false });
    expect(streams.map((s) => s.closed)).toEqual([true, false]);
    expect(live.takeEnded("u1", "conv-1")?.state).toBe("ended");
  });

  test("a detached conversation keeps listening for the grace period, then ends silently", () => {
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    vi.advanceTimersByTime(30_000);
    live.write("u1", FRAME);
    live.detach("u1", sink);
    stream(0).segment(final(0, "Still talking."));
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(stream(0).closed).toBe(false);

    vi.advanceTimersByTime(1);
    expect(stream(0).closed).toBe(true);
    expect(sent).toEqual([]);
    expect(live.stop("u1")).toBeNull();
    expect(live.takeEnded("u1", "conv-1")?.turns.map((turn) => turn.text)).toEqual([
      "Still talking.",
    ]);
  });

  test("detaching a sink that is not attached changes nothing", () => {
    const { sink } = recordingSink();
    live.start("u1", null, sink);
    live.detach("u1", recordingSink().sink);
    vi.advanceTimersByTime(GRACE_MS * 2);
    expect(stream(0).closed).toBe(false);
  });

  test("the conversation ends by itself after the maximum length and tells the sink", () => {
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    vi.advanceTimersByTime(30 * 60_000 - 1);
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ type: "live_state", state: "ended", conversationId: "conv-1" }]);
    expect(stream(0).closed).toBe(true);
    expect(live.stop("u1")).toBeNull();
  });

  test("a speech recognition error reopens the stream once, and the new stream carries on", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    stream(0).fail("Deepgram: connection closed (1011)");
    stream(0).segment(final(0, "From the dead stream."));
    stream(1).segment(final(0, "Hello again."));
    stream(1).fail("Deepgram: connection closed (1006)");
    stream(2).segment(final(1, "Hi."));
    live.write("u1", FRAME);

    expect(streams.map((s) => s.hints)).toEqual([
      ["Om Alve", "Elena Volkova"],
      ["Om Alve", "Elena Volkova"],
      ["Om Alve", "Elena Volkova"],
    ]);
    expect(sent).toEqual([
      { type: "heard", speaker: "me", text: "Hello again.", final: true },
      { type: "heard", speaker: "them", text: "Hi.", final: true },
    ]);
    expect(stream(2).frames).toBe(1);
  });

  test("when the reopened stream fails too, the sink hears why and the conversation stays", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    stream(0).segment(final(0, "Hi."));
    stream(0).fail("Deepgram: Busy");
    stream(1).fail("Deepgram: Busy");
    live.write("u1", FRAME);

    expect(streams).toHaveLength(2);
    expect(sent).toEqual([
      { type: "heard", speaker: "me", text: "Hi.", final: true },
      { type: "error", code: "upstream_failed", message: "Speech recognition stopped" },
    ]);
    expect(stream(1).frames).toBe(0);
    expect(live.stop("u1")).toBe("conv-1");
    expect(live.takeEnded("u1", "conv-1")?.turns).toHaveLength(1);
  });

  test("takeEnded hands an ended conversation to its owner once, for ten minutes", () => {
    live.start("u1", null, recordingSink().sink);
    expect(live.takeEnded("u1", "conv-1")).toBeNull();
    live.stop("u1");
    live.start("u1", null, recordingSink().sink);
    live.stop("u1");

    expect(live.takeEnded("u2", "conv-1")).toBeNull();
    expect(live.takeEnded("u1", "conv-1")?.id).toBe("conv-1");
    expect(live.takeEnded("u1", "conv-1")).toBeNull();
    vi.advanceTimersByTime(ENDED_KEEP_MS);
    expect(live.takeEnded("u1", "conv-2")).toBeNull();
  });

  test("no transcript text reaches the logs during a full conversation", () => {
    const logged: unknown[][] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const SPOKEN = ["Zanzibar marmalade", "quokka telescope", "violet harmonica"];
    const { sink } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    stream(0).segment({ speaker: 0, text: SPOKEN[0] ?? "", final: false, turnEnd: false });
    stream(0).segment(final(0, SPOKEN[0] ?? ""));
    stream(0).fail("Deepgram: connection closed (1011)");
    stream(1).segment(final(1, SPOKEN[1] ?? ""));
    live.detach("u1", sink);
    live.start("u1", TIM_BRIEF.id, sink);
    stream(1).segment(final(0, SPOKEN[2] ?? ""));
    live.stop("u1");

    const text = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThanOrEqual(4);
    for (const words of SPOKEN) {
      for (const word of words.split(" ")) expect(text).not.toContain(word);
    }
  });
});
