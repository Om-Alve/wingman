import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueDraft, CueInput, Who } from "../ports/cue";
import type { WearerProfile } from "../ports/research";
import type { LiveSegment, SttPort } from "../ports/stt";
import { ELENA, TIM_BRIEF } from "../testing";
import {
  createLiveService,
  type Dropped,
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

// answer resolves the request as the model would; who defaults to the other person.
type PendingCue = {
  input: CueInput;
  answer(draft: CueDraft | null, who?: Who): Promise<void>;
  fail(): Promise<void>;
};

let streams: StubStream[];
let live: LiveService;
let nextId: number;
let pendingCues: PendingCue[];
let dropped: Dropped[];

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
        new Promise((resolve, reject) => {
          pendingCues.push({
            input,
            answer: async (draft, who = "them") => {
              resolve({ who, cue: draft });
              await vi.advanceTimersByTimeAsync(0);
            },
            fail: async () => {
              reject(new Error("cue model down"));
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
    onDropped: (cue) => dropped.push(cue),
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-26T10:00:00.000Z") });
  streams = [];
  nextId = 0;
  pendingCues = [];
  dropped = [];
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

  test("heard is unknown until a turn is attributed, then sent again with its speaker", async () => {
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    const s = stream(0);
    s.segment({ speaker: 0, text: "Hi Tim", final: false, turnEnd: false });
    s.segment(final(0, "Hi Tim, I'm Om.", false));
    s.segment(final(0, "I build apps."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer(null, "me");
    s.segment(final(1, "Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer(null, "them");
    s.segment(final(null, "  "));
    s.segment(final(null, "Hello?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[2]?.answer(null, "unsure");

    expect(sent).toEqual([
      { type: "heard", speaker: "unknown", text: "Hi Tim", final: false },
      { type: "heard", speaker: "unknown", text: "Hi Tim, I'm Om.", final: false },
      { type: "heard", speaker: "unknown", text: "Hi Tim, I'm Om. I build apps.", final: true },
      { type: "heard", speaker: "me", text: "Hi Tim, I'm Om. I build apps.", final: true },
      { type: "heard", speaker: "unknown", text: "Nice to meet you.", final: true },
      { type: "heard", speaker: "them", text: "Nice to meet you.", final: true },
      { type: "no_cue" },
      { type: "heard", speaker: "unknown", text: "Hello?", final: true },
      { type: "no_cue" },
    ]);
    expect(pendingCues.map(({ input }) => input.turns.at(-1))).toEqual([
      { speaker: "unknown", text: "Hi Tim, I'm Om. I build apps.", voice: 0 },
      { speaker: "unknown", text: "Nice to meet you.", voice: 1 },
      { speaker: "unknown", text: "Hello?", voice: null },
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
      turns: [
        { speaker: "me", text: "Hi Tim, I'm Om. I build apps." },
        { speaker: "them", text: "Nice to meet you." },
        { speaker: "unknown", text: "Hello?" },
      ],
    });
  });

  test("a turn the request skipped takes its voice's side once that voice is trusted", async () => {
    const { sink, sent } = recordingSink();
    live.start("u1", TIM_BRIEF.id, sink);
    await vi.advanceTimersByTimeAsync(0);
    const s = stream(0);
    s.segment(final(0, TIM_BRIEF.opener));
    s.segment(final(1, "So you came over to talk about interns at Apple?"));
    s.segment(final(0, "Yes, and about what your team builds for students."));
    s.segment(final(1, "We build developer tools for the Swift Student Challenge."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer(null, "them");
    s.segment(final(1, "Most of our interns come from that challenge, in fact."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer(null, "them");
    s.segment(final(1, "And the best of them ship something in their first week."));
    await vi.advanceTimersByTimeAsync(250);
    live.stop("u1");

    expect(pendingCues.map(({ input }) => input.voiceSays)).toEqual([null, null, "them"]);
    expect(live.takeEnded("u1", "conv-1")?.turns.map((turn) => turn.speaker)).toEqual([
      "me",
      "them",
      "unknown",
      "them",
      "them",
      "them",
    ]);
    expect(
      sent.flatMap((message) =>
        message.type === "heard" && message.speaker !== "unknown" ? [message.speaker] : [],
      ),
    ).toEqual(["me", "them", "them"]);
  });

  test("heard carries the whole turn so far when a turn is split across segments, final only at its end", async () => {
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
      sent.filter((message) => message.type === "heard" && message.text !== "Hi Satya."),
    ).toEqual([
      { type: "heard", speaker: "unknown", text: "Speed is not a moat.", final: false },
      {
        type: "heard",
        speaker: "unknown",
        text: "Speed is not a moat. Collect failure",
        final: false,
      },
      {
        type: "heard",
        speaker: "unknown",
        text: "Speed is not a moat. Collect failure data first.",
        final: false,
      },
      {
        type: "heard",
        speaker: "unknown",
        text: "Speed is not a moat. Collect failure data first. Then talk to Priya.",
        final: true,
      },
      { type: "heard", speaker: "unknown", text: "Anything else?", final: true },
    ]);
  });

  test("the Even app's speaker role decides a turn at once, and an untagged turn waits for the model", async () => {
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
      ["unknown", "Hi Satya, I'm Om."],
      ["me", "Hi Satya, I'm Om."],
      ["unknown", "Nice to meet you."],
      ["them", "Nice to meet you."],
      ["unknown", "What brings you here?"],
      ["unknown", "Agents."],
      ["me", "Agents."],
    ]);
    expect(live.takeEnded("u1", "conv-1")?.turns.map((turn) => turn.speaker)).toEqual([
      "me",
      "them",
      "unknown",
      "me",
    ]);
    expect(logged.mock.calls.flat().at(-1)).toBe(
      "[relay] live conversation ended (stopped) after 0 s: 4 turns (me 2, them 1, unknown 1; decided by role 3, echo 0, model 0, voice 0), cues sent 0, none from the model 0, no_cue sent 0, dropped as repeats of a cue 0, as stale 0, as not theirs 0, retried 0; audio roles self 5, other 3, unknown 2",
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
      { type: "heard", speaker: "unknown", text: "Back again.", final: true },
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
      { type: "heard", speaker: "unknown", text: "Hello again.", final: true },
      { type: "heard", speaker: "unknown", text: "Hi.", final: true },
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
      { type: "heard", speaker: "unknown", text: "Hi.", final: true },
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
    await pendingCues[2]?.answer({ kind: "say", text: CUE_TEXT });
    live.stop("u1");

    const text = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThanOrEqual(5);
    expect(text).toContain("dropped as repeats of a cue 2, as stale 0");
    expect(text).toContain("retried 1");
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

// The wearer opens with the brief's opener, so the line is theirs without asking the model.
async function talking() {
  const recording = recordingSink();
  live.start("u1", TIM_BRIEF.id, recording.sink);
  await vi.advanceTimersByTimeAsync(0);
  stream(0).segment(final(0, TIM_BRIEF.opener));
  return recording;
}

const OPENED = { speaker: "me", text: TIM_BRIEF.opener };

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
          { ...OPENED, voice: 0 },
          { speaker: "unknown", text: "What are you building?", voice: 1 },
        ],
        cues: [],
        avoid: [],
        voiceSays: null,
        trigger: "them_spoke",
        // The opener names Swift, which the wearer's profile holds.
        ledger: `Wearer already covered: ${TIM_BRIEF.opener}`,
      },
    ]);
    await pendingCues[0]?.answer({ kind: "say", text: "I built StudyLoop." });
    expect(cues(sent)).toEqual([{ id: "conv-2", kind: "say", text: "I built StudyLoop." }]);
    expect(sent.filter((message) => message.type === "heard").at(-1)).toEqual({
      type: "heard",
      speaker: "them",
      text: "What are you building?",
      final: true,
    });
  });

  test("a turn the model reads as the wearer's gets no cue, and never shows as theirs", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Which team here works on student developer tools?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask what interns ship." }, "me");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(cues(sent)).toEqual([]);
    expect(
      sent.filter((message) => message.type === "heard" && message.speaker !== "unknown"),
    ).toEqual([
      { type: "heard", speaker: "me", text: TIM_BRIEF.opener, final: true },
      {
        type: "heard",
        speaker: "me",
        text: "Which team here works on student developer tools?",
        final: true,
      },
    ]);
  });

  test("an unsure model leaves a turn on an untrusted voice undecided and sends no cue", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Which team here works on student developer tools?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask what interns ship." }, "unsure");
    live.stop("u1");

    expect(cues(sent)).toEqual([]);
    expect(live.takeEnded("u1", "conv-1")?.turns.map((turn) => turn.speaker)).toEqual([
      "me",
      "unknown",
    ]);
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

  test("interims, and turns already known to be the wearer's, never ask for a cue", async () => {
    await talking();
    stream(0).segment({ speaker: 1, text: "So", final: false, turnEnd: false });
    stream(0).segment(final(1, `Sorry. ${TIM_BRIEF.ask}`));
    live.write("u1", FRAME, "self");
    stream(0).segment(final(1, "I build apps for students who learn to code."));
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

  test("a turn inside the gap after a cue is asked about at once, and its cue held until the gap ends", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    expect(pendingCues).toHaveLength(2);
    expect(pendingCues[1]?.input).toMatchObject({
      trigger: "them_spoke",
      turns: [
        OPENED,
        { speaker: "them", text: "Nice to meet you." },
        { speaker: "unknown", text: "Why not build this into Copilot?" },
      ],
    });
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(sent.filter((message) => message.type === "heard").at(-1)).toMatchObject({
      speaker: "them",
      text: "Why not build this into Copilot?",
    });
    await vi.advanceTimersByTimeAsync(4_250 - 1_500 - 1);
    expect(cues(sent).map((cue) => cue.text)).toEqual(["Ask about his interns."]);

    await vi.advanceTimersByTimeAsync(1);
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Ask about his interns.",
      "Copilot covers code, not agent runs.",
    ]);
  });

  test("turns that end while a request runs make it stale, and one rerun covers the newest", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    stream(0).segment(final(0, "Speed, mostly."));
    stream(0).segment(them("Speed is not a moat."));
    await vi.advanceTimersByTimeAsync(250);
    expect(pendingCues).toHaveLength(2);

    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(pendingCues[2]?.input.turns.at(-1)).toEqual({
      speaker: "unknown",
      text: "Speed is not a moat.",
      voice: 1,
    });
    await pendingCues[2]?.answer({ kind: "say", text: "Three teams already run it in CI." });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pendingCues).toHaveLength(3);
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Ask about his interns.",
      "Three teams already run it in CI.",
    ]);
  });

  test("a tap while a cue is held shows the held cue at once", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    live.requestCue("u1");
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Ask about his interns.",
      "Copilot covers code, not agent runs.",
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pendingCues).toHaveLength(2);
    expect(cues(sent)).toHaveLength(2);
  });

  test("stopping while a cue is held gives no cue", async () => {
    const { sent } = await cuedThenThemInsideTheGap();
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    live.stop("u1");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(cues(sent).map((cue) => cue.text)).toEqual(["Ask about his interns."]);
  });

  test("a request is answered at once though a turn ended while it ran, and that turn is asked about after", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    stream(0).segment(them("Why not build this into Copilot?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(cues(sent).map((cue) => cue.text)).toEqual(["Copilot covers code, not agent runs."]);
    await vi.advanceTimersByTimeAsync(250);

    expect(pendingCues.map(({ input }) => [input.trigger, input.turns.at(-1)?.speaker])).toEqual([
      ["requested", "me"],
      ["them_spoke", "unknown"],
    ]);
    await pendingCues[1]?.answer({
      kind: "ask",
      text: "Ask which teams tried to build it in-house.",
    });
    expect(sent.filter((message) => message.type === "heard").at(-1)).toEqual({
      type: "heard",
      speaker: "them",
      text: "Why not build this into Copilot?",
      final: true,
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Copilot covers code, not agent runs.",
      "Ask which teams tried to build it in-house.",
    ]);
  });

  test("a request is answered at once, even inside the gap", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "say", text: "I ship iOS apps every week." });
    live.requestCue("u1");
    expect(pendingCues.map(({ input }) => input.trigger)).toEqual(["requested", "requested"]);
    expect(pendingCues[1]?.input.cues).toEqual([
      { kind: "say", text: "I ship iOS apps every week." },
    ]);
    await pendingCues[1]?.answer({ kind: "ask", text: "What makes an intern stand out?" });

    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "I ship iOS apps every week.",
      "What makes an intern stand out?",
    ]);
  });

  test("a request that gets no cue, or a repeat and then nothing, is answered with no_cue", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer(null);
    expect(sent.at(-1)).toEqual({ type: "no_cue" });
    live.requestCue("u1");
    await pendingCues[1]?.answer({ kind: "ask", text: "Ask about his interns." });
    live.requestCue("u1");
    await pendingCues[2]?.answer({ kind: "ask", text: "Ask about his interns, please." });
    expect(pendingCues[3]?.input.avoid).toEqual([
      "Ask about his interns.",
      "Ask about his interns, please.",
    ]);
    expect(sent.filter((message) => message.type === "no_cue")).toHaveLength(1);
    await pendingCues[3]?.answer(null);

    expect(cues(sent).map((cue) => cue.text)).toEqual(["Ask about his interns."]);
    expect(sent.filter((message) => message.type === "no_cue")).toHaveLength(2);
  });

  test("a requested cue that repeats an earlier cue is retried once, then covered", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    live.requestCue("u1");
    await pendingCues[1]?.answer({ kind: "ask", text: "Ask about his interns, please." });
    await pendingCues[2]?.answer({ kind: "ask", text: "Ask him about the interns." });

    expect(pendingCues[2]?.input.avoid).toEqual([
      "Ask about his interns.",
      "Ask about his interns, please.",
    ]);
    expect(cues(sent)).toEqual([
      { id: "conv-2", kind: "ask", text: "Ask about his interns." },
      {
        id: "conv-3",
        kind: "steer",
        text: "Covered. Listen, follow their point",
      },
    ]);
  });

  // Whether a cue repeats the wearer is the cue model's to judge, from the wearer's lines in its
  // request.
  test("a cue that shares most of its words with a line the wearer said is still sent", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Why did you come over?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({
      kind: "say",
      text: "The Swift Student Challenge post made me say hello.",
    });

    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "The Swift Student Challenge post made me say hello.",
    ]);
    expect(dropped).toEqual([]);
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

  test("dropped cues are counted by why they were dropped, and only the hook hears their text", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { sent } = await talking();
    stream(0).segment(them("Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    await vi.advanceTimersByTimeAsync(5_000);
    stream(0).segment(them("I ship iOS apps every week."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "ask", text: "Ask what interns ship." }, "me");
    stream(0).segment(them("Anything else?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[2]?.answer({ kind: "ask", text: "Ask about his interns, please." });
    live.stop("u1");

    expect(cues(sent).map((cue) => cue.text)).toEqual(["Ask about his interns."]);
    expect(dropped).toEqual([
      { reason: "not_them", draft: { kind: "ask", text: "Ask what interns ship." } },
      {
        reason: "repeat",
        draft: { kind: "ask", text: "Ask about his interns, please." },
        of: "Ask about his interns.",
        share: 0.5,
      },
    ]);
    const ended = logged.mock.calls.flat().find((line) => String(line).includes("ended"));
    expect(ended).toBe(
      "[relay] live conversation ended (stopped) after 6 s: 4 turns (me 2, them 2, unknown 0; decided by role 0, echo 1, model 3, voice 0), cues sent 1, none from the model 0, no_cue sent 1, dropped as repeats of a cue 1, as stale 0, as not theirs 1, retried 0; audio roles self 0, other 0, unknown 0",
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("interns");
  });

  test("one generation at a time: triggers while generating join the run in flight", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    stream(0).segment(them("Sorry, what was your name?"));
    await vi.advanceTimersByTimeAsync(250);
    live.requestCue("u1");
    expect(pendingCues).toHaveLength(1);

    await pendingCues[0]?.answer({ kind: "say", text: "I'm Om." });
    expect(pendingCues).toHaveLength(1);
    expect(cues(sent).map((cue) => cue.text)).toEqual(["I'm Om."]);
  });

  test("a result is discarded when a turn that may be theirs ended after it started", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Hello."));
    await vi.advanceTimersByTimeAsync(250);
    stream(0).segment(final(1, "Where do you", false));
    await pendingCues[0]?.answer({ kind: "say", text: "Good to meet you." });
    expect(cues(sent).map((cue) => cue.text)).toEqual(["Good to meet you."]);

    stream(0).segment(final(1, "study?", true));
    await vi.advanceTimersByTimeAsync(4_000);
    stream(0).segment(them("And what year are you in?"));
    await vi.advanceTimersByTimeAsync(250);
    expect(pendingCues).toHaveLength(2);
    await pendingCues[1]?.answer({ kind: "say", text: "Studying at the University of Dubai." });
    expect(pendingCues).toHaveLength(3);
    await pendingCues[2]?.answer({ kind: "say", text: "I'm in my final year." });
    expect(cues(sent).map((cue) => cue.text)).toEqual([
      "Good to meet you.",
      "I'm in my final year.",
    ]);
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

// What reaches the lens after the opener: decided lines, cues, and no_cue, in order.
function told(sent: readonly ServerMessage[]): string[] {
  return sent.slice(2).flatMap((message) => {
    if (message.type === "heard") return message.speaker === "unknown" ? [] : [message.speaker];
    if (message.type === "cue") return [`cue ${message.cue.text}`];
    return message.type === "no_cue" ? ["no_cue"] : [];
  });
}

describe("no_cue without a decider", () => {
  test("their turn the model writes nothing for is told no_cue after its line", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer(null);
    expect(told(sent)).toEqual(["them", "no_cue"]);
  });

  test("a failed cue call is told no_cue", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sent } = await talking();
    stream(0).segment(them("What are you building?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.fail();
    expect(told(sent)).toEqual(["no_cue"]);
  });

  test("a cue dropped as a repeat of an earlier cue is told no_cue", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    stream(0).segment(them("Anything else?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "ask", text: "Ask about his interns, please." });
    expect(told(sent)).toEqual(["them", "cue Ask about his interns.", "them", "no_cue"]);
  });

  test("a cue dropped as not theirs, from an unsure model, is told no_cue", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Which team works on student tools?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask what interns ship." }, "unsure");
    expect(told(sent)).toEqual(["no_cue"]);
  });

  test("a turn the model reads as the wearer's is not told no_cue, with a cue or without", async () => {
    const { sent } = await talking();
    stream(0).segment(them("I ship iOS apps every week."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask what interns ship." }, "me");
    stream(0).segment(them("Mostly in Swift."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer(null, "me");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told(sent)).toEqual(["me", "me"]);
  });

  test("a stale result is not told no_cue while the newer turn's request runs, and its answer decides", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Hello."));
    await vi.advanceTimersByTimeAsync(250);
    stream(0).segment(them("Where do you study?"));
    await pendingCues[0]?.answer({ kind: "say", text: "Good to meet you." });
    expect(told(sent)).toEqual(["them"]);
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer(null);
    expect(told(sent)).toEqual(["them", "them", "no_cue"]);
  });

  test("a cue held for the gap is not told no_cue", async () => {
    const { sent } = await talking();
    stream(0).segment(them("Nice to meet you."));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    stream(0).segment(them("Why not build this into Copilot?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(told(sent)).toEqual(["them", "cue Ask about his interns.", "them"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told(sent)).toEqual([
      "them",
      "cue Ask about his interns.",
      "them",
      "cue Copilot covers code, not agent runs.",
    ]);
  });

  test("a tap is told no_cue when nothing comes, and not while its retry runs", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    await pendingCues[0]?.answer({ kind: "ask", text: "Ask about his interns." });
    live.requestCue("u1");
    await pendingCues[1]?.answer({ kind: "ask", text: "Ask about his interns, please." });
    expect(told(sent)).toEqual(["cue Ask about his interns."]);
    await pendingCues[2]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    live.requestCue("u1");
    await pendingCues[3]?.answer(null);
    expect(told(sent)).toEqual([
      "cue Ask about his interns.",
      "cue Copilot covers code, not agent runs.",
      "no_cue",
    ]);
  });

  test("a tap is told no_cue though their newer turn is still to be asked about", async () => {
    const { sent } = await talking();
    live.requestCue("u1");
    stream(0).segment(them("Why not build this into Copilot?"));
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[0]?.answer(null);
    expect(told(sent)).toEqual(["no_cue"]);
    await vi.advanceTimersByTimeAsync(250);
    await pendingCues[1]?.answer({ kind: "say", text: "Copilot covers code, not agent runs." });
    expect(told(sent)).toEqual(["no_cue", "them", "cue Copilot covers code, not agent runs."]);
  });
});
