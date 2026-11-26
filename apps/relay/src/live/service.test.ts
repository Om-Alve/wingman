import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueDraft, CueInput } from "../ports/cue";
import type { WearerProfile } from "../ports/research";
import type { LiveSegment, SttPort } from "../ports/stt";
import { ELENA, TIM_BRIEF } from "../testing";
import {
  createLiveService,
  ENDED_KEEP_MS,
  HINT_WAIT_MS,
  type LiveDeps,
  type LiveService,
  type LiveSink,
} from "./service";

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

type PendingCue = { input: CueInput; answer(draft: CueDraft | null): Promise<void> };

let streams: StubStream[];
let live: LiveService;
let nextId: number;
let pendingCues: PendingCue[];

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

function serviceWith(
  profile: LiveDeps["profile"] = { wearerProfile: async () => WEARER },
  accountName = "Om Alve",
): LiveService {
  return createLiveService({
    stt: stubStt(),
    llm: {
      cue: (input) =>
        new Promise((resolve) => {
          pendingCues.push({
            input,
            answer: async (draft) => {
              resolve(draft);
              await vi.advanceTimersByTimeAsync(0);
            },
          });
        }),
    },
    profile,
    briefs: { get: (_uid, briefId) => (briefId === TIM_BRIEF.id ? TIM_BRIEF : null) },
    contacts: { listAll: () => [ELENA] },
    wearerName: () => accountName,
    newId: () => `conv-${++nextId}`,
    nowMs: () => Date.now(),
    config: { resumeGraceMs: GRACE_MS, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-26T10:00:00.000Z") });
  streams = [];
  nextId = 0;
  pendingCues = [];
  live = serviceWith();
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
    expect(streams).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(streams.map((s) => s.hints)).toEqual([
      ["Tim Cook", "Apple", "Om Alve", "StudyLoop", "Swift", "Elena Volkova"],
    ]);
  });

  test("audio that arrives while the profile loads reaches the stream once it opens", async () => {
    let loaded: (wearer: WearerProfile) => void = () => undefined;
    live = serviceWith({
      wearerProfile: () =>
        new Promise((resolve) => {
          loaded = resolve;
        }),
    });
    live.start("u1", null, recordingSink().sink);
    live.write("u1", FRAME, "unknown");
    live.write("u1", FRAME, "unknown");
    expect(streams).toEqual([]);
    loaded({ name: "Om Alve", summary: "Engineer at TurboML. Built smolGPT." });
    await vi.advanceTimersByTimeAsync(0);
    live.write("u1", FRAME, "unknown");
    expect(streams.map((s) => [s.hints, s.frames])).toEqual([
      [["Om Alve", "TurboML", "smolGPT", "Elena Volkova"], 3],
    ]);
  });

  test("the profile's name is the hint, not the account name, and the account name stands in without a profile", async () => {
    live = serviceWith({ wearerProfile: async () => WEARER }, "Om");
    live.start("u1", null, recordingSink().sink);
    await vi.advanceTimersByTimeAsync(0);
    live.stop("u1");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    live = serviceWith({ wearerProfile: () => Promise.reject(new Error("Notion: 503")) }, "Om");
    live.start("u2", null, recordingSink().sink);
    await vi.advanceTimersByTimeAsync(0);
    expect(streams.map((s) => s.hints)).toEqual([
      ["Om Alve", "StudyLoop", "Swift", "Elena Volkova"],
      ["Om", "Elena Volkova"],
    ]);
  });

  test("a profile that never loads opens the stream after 1.5 seconds with the account name", async () => {
    live = serviceWith({ wearerProfile: () => new Promise(() => undefined) }, "Om");
    live.start("u1", null, recordingSink().sink);
    live.write("u1", FRAME, "unknown");
    await vi.advanceTimersByTimeAsync(HINT_WAIT_MS - 1);
    expect(streams).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(streams.map((s) => [s.hints, s.frames])).toEqual([[["Om", "Elena Volkova"], 1]]);
  });

  test("a conversation stopped before its stream opens never opens one", async () => {
    live.start("u1", null, recordingSink().sink);
    live.write("u1", FRAME, "unknown");
    expect(live.stop("u1")).toBe("conv-1");
    await vi.advanceTimersByTimeAsync(HINT_WAIT_MS);
    expect(streams).toEqual([]);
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
      { type: "heard", speaker: "me", text: "Hi Tim, I'm Om. I build apps.", final: true },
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

  test("heard carries the whole turn so far when a turn is split across segments", async () => {
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    const s = stream(0);
    s.segment(final(0, "Hi Satya."));
    s.segment(final(1, "Speed is not a moat.", false));
    s.segment({ speaker: 1, text: "Collect failure", final: false, turnEnd: false });
    s.segment(final(1, "Collect failure data first.", false));
    s.segment(final(1, "Then talk to Priya."));
    s.segment(final(1, "Anything else?"));

    expect(
      sent.filter((message) => message.type === "heard" && message.speaker === "them"),
    ).toEqual([
      { type: "heard", speaker: "them", text: "Speed is not a moat.", final: true },
      {
        type: "heard",
        speaker: "them",
        text: "Speed is not a moat. Collect failure",
        final: false,
      },
      {
        type: "heard",
        speaker: "them",
        text: "Speed is not a moat. Collect failure data first.",
        final: true,
      },
      {
        type: "heard",
        speaker: "them",
        text: "Speed is not a moat. Collect failure data first. Then talk to Priya.",
        final: true,
      },
      { type: "heard", speaker: "them", text: "Anything else?", final: true },
    ]);
  });

  test("the Even app's speaker role overrides the diarization label, and unknown falls back to it", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    for (const role of ["self", "self", "self", "other", "other", "other"] as const) {
      live.write("u1", FRAME, role);
    }
    live.write("u1", FRAME, "unknown");
    live.write("u1", FRAME, "unknown");
    const s = stream(0);
    s.segment({ ...final(1, "Hi Satya, I'm Om."), span: { startSec: 0, endSec: 0.28 } });
    s.segment({ ...final(1, "Nice to meet you."), span: { startSec: 0.31, endSec: 0.58 } });
    s.segment({ ...final(0, "What brings you here?"), span: { startSec: 0.61, endSec: 0.79 } });
    live.write("u1", FRAME, "self");
    live.write("u1", FRAME, "self");
    s.segment(final(0, "Agents."));
    live.stop("u1");

    expect(
      sent.flatMap((message) =>
        message.type === "heard" ? [[message.speaker, message.text]] : [],
      ),
    ).toEqual([
      ["me", "Hi Satya, I'm Om."],
      ["them", "Nice to meet you."],
      ["them", "What brings you here?"],
      ["me", "Agents."],
    ]);
    expect(live.takeEnded("u1", "conv-1")?.speakerMap).toEqual({ wearer: 1 });
    expect(logged.mock.calls.flat().at(-1)).toBe(
      "[relay] live conversation ended (stopped) after 0 s: 4 turns (me 2, them 2, unknown 0; decided by role 3, voice 1, none 0), cues sent 0, none from the model 0, dropped as repeats 0, dropped as stale 0; audio roles self 5, other 3, unknown 2",
    );
  });

  test("an unknown brief id proceeds without a brief", async () => {
    live.start("u1", "brief-missing", recordingSink().sink);
    await vi.advanceTimersByTimeAsync(0);
    live.stop("u1");
    expect(live.takeEnded("u1", "conv-1")).toMatchObject({ briefId: "brief-missing", brief: null });
    expect(stream(0).hints).toEqual(["Om Alve", "StudyLoop", "Swift", "Elena Volkova"]);
  });

  test("write feeds the open stream, and stop closes it and answers null after", async () => {
    live.start("u1", null, recordingSink().sink);
    await vi.advanceTimersByTimeAsync(0);
    live.write("u1", FRAME, "unknown");
    live.write("u1", FRAME, "unknown");
    live.write("u2", FRAME, "unknown");

    expect(live.stop("u1")).toBe("conv-1");
    live.write("u1", FRAME, "unknown");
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
    live.write("u1", FRAME, "unknown");

    expect(stream(0)).toMatchObject({ frames: 1, closed: false });
  });

  test("a start after the grace period ends the old conversation and starts a new one", async () => {
    const { sink } = recordingSink();
    live.start("u1", null, sink);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);

    expect(live.start("u1", null, sink)).toEqual({ conversationId: "conv-2", resumed: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(streams.map((s) => s.closed)).toEqual([true, false]);
    expect(live.takeEnded("u1", "conv-1")?.state).toBe("ended");
  });

  test("a detached conversation keeps listening for the grace period, then ends silently", () => {
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    vi.advanceTimersByTime(30_000);
    live.write("u1", FRAME, "unknown");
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

  test("a speech recognition error reopens the stream once, and the new stream carries on", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    await vi.advanceTimersByTimeAsync(0);
    stream(0).fail("Deepgram: connection closed (1011)");
    stream(0).segment(final(0, "From the dead stream."));
    stream(1).segment(final(0, "Hello again."));
    stream(1).fail("Deepgram: connection closed (1006)");
    stream(2).segment(final(1, "Hi."));
    live.write("u1", FRAME, "unknown");

    expect(streams.map((s) => s.hints)).toEqual([
      ["Om Alve", "StudyLoop", "Swift", "Elena Volkova"],
      ["Om Alve", "StudyLoop", "Swift", "Elena Volkova"],
      ["Om Alve", "StudyLoop", "Swift", "Elena Volkova"],
    ]);
    expect(sent).toEqual([
      { type: "heard", speaker: "me", text: "Hello again.", final: true },
      { type: "heard", speaker: "them", text: "Hi.", final: true },
    ]);
    expect(stream(2).frames).toBe(1);
  });

  test("when the reopened stream fails too, the sink hears why and the conversation stays", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sink, sent } = recordingSink();
    live.start("u1", null, sink);
    await vi.advanceTimersByTimeAsync(0);
    stream(0).segment(final(0, "Hi."));
    stream(0).fail("Deepgram: Busy");
    stream(1).fail("Deepgram: Busy");
    live.write("u1", FRAME, "unknown");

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

  test("no transcript or cue text reaches the logs during a full conversation", async () => {
    const logged: unknown[][] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const SPOKEN = ["Zanzibar marmalade", "quokka telescope", "violet harmonica"];
    const CUE_TEXT = "Mention pangolin cartography";
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    stream(0).segment({ speaker: 0, text: SPOKEN[0] ?? "", final: false, turnEnd: false });
    stream(0).segment(final(0, SPOKEN[0] ?? ""));
    stream(0).fail("Deepgram: connection closed (1011)");
    stream(1).segment(final(1, SPOKEN[1] ?? ""));
    live.detach("u1", sink);
    live.start("u1", TIM_BRIEF.id, sink);
    stream(1).segment(final(0, SPOKEN[2] ?? ""));
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "say", text: CUE_TEXT });
    live.requestCue("u1");
    await pendingCues[1]?.answer({ kind: "say", text: CUE_TEXT });
    live.stop("u1");

    const text = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThanOrEqual(5);
    expect(text).toContain("dropped as repeats 1");
    expect(sent.filter((message) => message.type === "cue")).toHaveLength(2);
    for (const words of [...SPOKEN, CUE_TEXT]) {
      for (const word of words.split(" ")) expect(text).not.toContain(word);
    }
  });
});

const them = (text: string): LiveSegment => final(1, text);

function cues(sent: readonly ServerMessage[]) {
  return sent.flatMap((message) => (message.type === "cue" ? [message.cue] : []));
}

async function talking() {
  const recording = recordingSink();
  live.start("u1", TIM_BRIEF.id, recording.sink);
  await vi.advanceTimersByTimeAsync(0);
  stream(0).segment(final(0, "Hi Tim, I'm Om."));
  return recording;
}

describe("live cues", () => {
  test("the other person's turn end asks for a cue after the debounce, with the conversation", async () => {
    const { sent } = await talking();
    stream(0).segment(them("What are you building?"));
    await vi.advanceTimersByTimeAsync(249);
    expect(pendingCues).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(pendingCues.map(({ input }) => input)).toEqual([
      {
        goal: "an internship",
        wearer: WEARER,
        brief: TIM_BRIEF,
        turns: [
          { speaker: "me", text: "Hi Tim, I'm Om." },
          { speaker: "them", text: "What are you building?" },
        ],
        cues: [],
        trigger: "them_spoke",
      },
    ]);
    await pendingCues[0]?.answer({ kind: "say", text: "I built StudyLoop." });
    expect(cues(sent)).toEqual([{ id: "conv-2", kind: "say", text: "I built StudyLoop." }]);
  });

  test("a turn split across segments, or two turn ends close together, asks once", async () => {
    await talking();
    stream(0).segment(final(1, "So what", false));
    stream(0).segment(final(1, "", true));
    await vi.advanceTimersByTimeAsync(100);
    stream(0).segment(them("brings you here?"));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(pendingCues).toHaveLength(1);
  });

  test("my own turns and interims never ask for a cue", async () => {
    await talking();
    stream(0).segment({ speaker: 1, text: "So", final: false, turnEnd: false });
    stream(0).segment(final(0, "I build apps."));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pendingCues).toHaveLength(0);
  });

  // The first cue lands 250 ms in, so the gap after it ends at 4250 ms.
  async function cuedThenThemInsideTheGap() {
    const recording = await talking();
    stream(0).segment(them("Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    await vi.advanceTimersByTimeAsync(1_000);
    stream(0).segment(them("Why not build this into Copilot?"));
    await vi.advanceTimersByTimeAsync(250);
    return recording;
  }

  test("a turn inside the gap after a cue is deferred to the end of the gap, not dropped", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    await vi.advanceTimersByTimeAsync(4_250 - 1_500 - 1);
    expect(pendingCues).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(pendingCues).toHaveLength(2);
    expect(pendingCues[1]?.input).toMatchObject({
      trigger: "them_spoke",
      turns: [
        { speaker: "me", text: "Hi Tim, I'm Om." },
        { speaker: "them", text: "Nice to meet you." },
        { speaker: "them", text: "Why not build this into Copilot?" },
      ],
    });
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Ask about his interns.",
      "Copilot covers code, not agent runs.",
    ]);
  });

  test("two turns inside the gap give one cue after it, with the newest transcript", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    stream(0).segment(final(0, "Speed, mostly."));
    stream(0).segment(them("Speed is not a moat."));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(pendingCues).toHaveLength(2);
    expect(pendingCues[1]?.input.turns.at(-1)).toEqual({
      speaker: "them",
      text: "Speed is not a moat.",
    });
    await pendingCues[1]?.answer({ kind: "say", text: "Three teams already run it in CI." });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pendingCues).toHaveLength(2);
    expect(cues(sent)).toHaveLength(2);
  });

  test("a tap during the wait gives one cue at once, not two", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    live.requestCue("u1");
    expect(pendingCues.map(({ input }) => input.trigger)).toEqual(["them_spoke", "requested"]);
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(pendingCues).toHaveLength(2);
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Ask about his interns.",
      "Copilot covers code, not agent runs.",
    ]);
  });

  test("stopping during the wait gives no cue", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    live.stop("u1");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(pendingCues).toHaveLength(1);
    expect(cues(sent).map((cue) => cue.text)).toEqual(["Ask about his interns."]);
  });

  test("a request is answered at once, even inside the gap", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "say", text: "Tim, I build Swift apps." });
    live.requestCue("u1");
    expect(pendingCues.map(({ input }) => input.trigger)).toEqual(["requested", "requested"]);
    expect(pendingCues[1]?.input.cues).toEqual([{ kind: "say", text: "Tim, I build Swift apps." }]);
    await pendingCues[1]?.answer({ kind: "ask", text: "What makes an intern stand out?" });

    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Tim, I build Swift apps.",
      "What makes an intern stand out?",
    ]);
  });

  test("a request that gets no cue, or a repeat, is answered with nothing new", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer(null);
    live.requestCue("u1");
    await pendingCues[1]?.answer({ kind: "steer", text: "nothing new. keep going." });

    expect(cues(sent)).toEqual([
      { id: "conv-2", kind: "steer", text: "Nothing new. Keep going." },
      { id: "conv-3", kind: "steer", text: "Nothing new. Keep going." },
    ]);
  });

  test("a cue that repeats the previous one is not sent again", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "say", text: "I built StudyLoop." });
    await vi.advanceTimersByTimeAsync(5_000);
    stream(0).segment(them("Tell me more."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "say", text: "I BUILT STUDYLOOP." });

    expect(cues(sent).map((cue) => cue.text)).toEqual(["I built StudyLoop."]);
  });

  test("one generation at a time: a trigger while generating reruns once with the newest transcript", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    stream(0).segment(them("Sorry, what was your name?"));
    await vi.advanceTimersByTimeAsync(250);
    live.requestCue("u1");
    expect(pendingCues).toHaveLength(1);

    await pendingCues[0]?.answer({ kind: "say", text: "A stale line." });
    expect(pendingCues).toHaveLength(2);
    expect(pendingCues[1]?.input).toMatchObject({
      trigger: "requested",
      turns: [
        { speaker: "me", text: "Hi Tim, I'm Om." },
        { speaker: "them", text: "Sorry, what was your name?" },
      ],
    });
    await pendingCues[1]?.answer({ kind: "say", text: "I'm Om." });
    expect(pendingCues).toHaveLength(2);
    expect(cues(sent).map((cue) => cue.text)).toEqual(["I'm Om."]);
  });

  test("a result is discarded when the other person spoke after it started", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Hello."));
    await vi.advanceTimersByTimeAsync(250);
    stream(0).segment(final(1, "Where do you study?", false));
    await pendingCues[0]?.answer({ kind: "say", text: "Hello, Tim." });
    expect(cues(sent)).toEqual([]);
    expect(pendingCues).toHaveLength(1);

    stream(0).segment(final(1, "", true));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "say", text: "At the University of Dubai." });
    expect(cues(sent).map((cue) => cue.text)).toEqual(["At the University of Dubai."]);
  });

  test("no cue arrives after the conversation stops", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    stream(0).segment(them("Bye."));
    live.stop("u1");
    await pendingCues[0]?.answer({ kind: "say", text: "Thanks, Tim." });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(cues(sent)).toEqual([]);
    expect(pendingCues).toHaveLength(1);
    expect(live.requestCue("u1")).toBe(false);
    expect(live.takeEnded("u1", "conv-1")?.cues).toEqual([]);
  });

  test("a cue is recorded in the conversation", async () => {
    await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "fact", text: "He praised shipping over resumes." });
    live.stop("u1");

    expect(live.takeEnded("u1", "conv-1")?.cues).toEqual([
      {
        cue: { id: "conv-2", kind: "fact", text: "He praised shipping over resumes." },
        atMs: Date.parse("2026-11-26T10:00:00.000Z"),
      },
    ]);
  });
});
