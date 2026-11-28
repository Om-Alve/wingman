import { type Cue, FIXTURE_BRIEF, type ServerMessage } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { type Coach, coachState } from "./coach";
import { reduce } from "./reduce";
import type { LiveScreen } from "./state";
import { NOW_MS, shown, stateOn } from "./test-fixtures";

const SAY: Cue = {
  id: "cue-say",
  kind: "say",
  text: "I built a coach that shows the next line to say.",
};
const RISK: Cue = {
  id: "cue-risk",
  kind: "say",
  text: "Fair. Nothing is recorded, and I tell people first.",
  risk: true,
};
const QUESTION = "So what are you building on the glasses?";

const liveOn = (overrides: Partial<LiveScreen> = {}): LiveScreen => ({
  kind: "live",
  briefId: FIXTURE_BRIEF.id,
  brief: FIXTURE_BRIEF,
  phase: "listening",
  view: { kind: "cue" },
  cue: null,
  pendingCue: null,
  cueRequestedAtMs: null,
  heard: null,
  turn: null,
  lastThem: null,
  wearerSpoke: true,
  startedAtMs: NOW_MS,
  endArmedAtMs: null,
  returnTo: { kind: "home", cursor: 0 },
  ...overrides,
});

const awaiting = { text: QUESTION, endedAtMs: NOW_MS, awaiting: true };
const settled = { text: QUESTION, endedAtMs: NOW_MS, awaiting: false };
const LISTENING: Coach = { kind: "listening" };
const THINKING: Coach = { kind: "analyzing", about: QUESTION };

describe("coachState", () => {
  test.each<[string, LiveScreen, number, Coach]>([
    ["nothing pending is listening", liveOn(), NOW_MS, LISTENING],
    ["a settled turn is listening", liveOn({ turn: settled }), NOW_MS, LISTENING],
    ["a turn that just ended is analyzing", liveOn({ turn: awaiting }), NOW_MS, THINKING],
    [
      "a turn 5999 ms after it ended is analyzing",
      liveOn({ turn: awaiting }),
      NOW_MS + 5999,
      THINKING,
    ],
    [
      "a turn 6000 ms after it ended is listening",
      liveOn({ turn: awaiting }),
      NOW_MS + 6000,
      LISTENING,
    ],
    [
      "a tap before any turn ended is analyzing nothing in particular",
      liveOn({ cueRequestedAtMs: NOW_MS }),
      NOW_MS,
      { kind: "analyzing", about: null },
    ],
    [
      "a tap 8000 ms old is analyzing the last turn",
      liveOn({ cueRequestedAtMs: NOW_MS, turn: settled }),
      NOW_MS + 8000,
      THINKING,
    ],
    [
      "a tap 8001 ms old is listening",
      liveOn({ cueRequestedAtMs: NOW_MS, turn: settled }),
      NOW_MS + 8001,
      LISTENING,
    ],
    [
      "a tap over a cue is analyzing",
      liveOn({ cueRequestedAtMs: NOW_MS, cue: shown(SAY) }),
      NOW_MS,
      { kind: "analyzing", about: null },
    ],
    [
      "a cue is a suggestion with the line it answers",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      NOW_MS,
      { kind: "suggestion", cue: SAY, re: QUESTION, thinking: false },
    ],
    [
      "a cue 25000 ms old is still a suggestion",
      liveOn({ cue: shown(SAY) }),
      NOW_MS + 25_000,
      { kind: "suggestion", cue: SAY, re: null, thinking: false },
    ],
    ["a cue 25001 ms old is listening", liveOn({ cue: shown(SAY) }), NOW_MS + 25_001, LISTENING],
    [
      "a cue with a newer line from them is an earlier suggestion",
      liveOn({ cue: shown(SAY, NOW_MS, { earlier: true, re: QUESTION }) }),
      NOW_MS,
      { kind: "suggestion_earlier", cue: SAY, re: QUESTION, thinking: false },
    ],
    [
      "a risk cue is recover",
      liveOn({ cue: shown(RISK, NOW_MS, { re: QUESTION }) }),
      NOW_MS,
      { kind: "recover", cue: RISK, re: QUESTION, thinking: false },
    ],
    [
      "an earlier risk cue is still recover",
      liveOn({ cue: shown(RISK, NOW_MS, { earlier: true }) }),
      NOW_MS,
      { kind: "recover", cue: RISK, re: null, thinking: false },
    ],
    [
      "a cue said 2999 ms ago is used",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }) }),
      NOW_MS + 2999,
      { kind: "used", cue: SAY },
    ],
    [
      "a cue said 3000 ms ago is listening",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }) }),
      NOW_MS + 3000,
      LISTENING,
    ],
    [
      "a turn ending over a cue keeps the suggestion, thinking",
      liveOn({ cue: shown(SAY), turn: awaiting }),
      NOW_MS,
      { kind: "suggestion", cue: SAY, re: null, thinking: true },
    ],
    [
      "a turn ending over an earlier cue keeps it, thinking",
      liveOn({ cue: shown(SAY, NOW_MS, { earlier: true, re: QUESTION }), turn: awaiting }),
      NOW_MS + 1000,
      { kind: "suggestion_earlier", cue: SAY, re: QUESTION, thinking: true },
    ],
    [
      "a turn ending over a recovery keeps it, thinking",
      liveOn({ cue: shown(RISK), turn: awaiting }),
      NOW_MS,
      { kind: "recover", cue: RISK, re: null, thinking: true },
    ],
    [
      "a cue waiting behind the one on the lens is thinking",
      liveOn({ cue: shown(SAY), pendingCue: { cue: RISK, re: null } }),
      NOW_MS,
      { kind: "suggestion", cue: SAY, re: null, thinking: true },
    ],
    [
      "a turn that stopped awaiting over a cue is no longer thinking",
      liveOn({ cue: shown(SAY), turn: awaiting }),
      NOW_MS + 6000,
      { kind: "suggestion", cue: SAY, re: null, thinking: false },
    ],
    [
      "a turn ending over a stale cue is analyzing",
      liveOn({ cue: shown(SAY, NOW_MS - 25_001), turn: awaiting }),
      NOW_MS,
      THINKING,
    ],
    [
      "a tap over a cue while a turn awaits is analyzing that turn",
      liveOn({ cue: shown(SAY), turn: awaiting, cueRequestedAtMs: NOW_MS }),
      NOW_MS,
      THINKING,
    ],
    [
      "a turn ending over a used cue is analyzing",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }), turn: awaiting }),
      NOW_MS + 1000,
      THINKING,
    ],
  ])("%s", (_, screen, nowMs, coach) => {
    expect(coachState(screen, nowMs)).toEqual(coach);
  });
});

type Event = ServerMessage | "tick" | "tap";

const heard = (text: string, speaker: "me" | "them" | "unknown"): ServerMessage => ({
  type: "heard",
  speaker,
  text,
  final: true,
});

// Each event moves the clock to its own time, so the state after it is read at that time.
function after(screen: LiveScreen, events: readonly [number, Event][]): Coach["kind"] {
  let state = stateOn(screen);
  for (const [offset, event] of events) {
    const atMs = NOW_MS + offset;
    state =
      event === "tick"
        ? reduce(state, { type: "tick", nowMs: atMs }).state
        : event === "tap"
          ? reduce(state, { type: "input", input: "tap", atMs }).state
          : reduce({ ...state, nowMs: atMs }, { type: "server", message: event }).state;
  }
  if (state.screen.kind !== "live") throw new Error(`on ${state.screen.kind}, not live`);
  return coachState(state.screen, state.nowMs).kind;
}

describe("transitions", () => {
  const sayCue: ServerMessage = { type: "cue", cue: SAY };
  test.each<[string, LiveScreen, [number, Event][], Coach["kind"]]>([
    [
      "listening, an unknown turn ends: analyzing",
      liveOn(),
      [[0, heard(QUESTION, "unknown")]],
      "analyzing",
    ],
    [
      "listening, their line ends: analyzing",
      liveOn(),
      [[0, heard(QUESTION, "them")]],
      "analyzing",
    ],
    [
      "listening, an interim line: still listening",
      liveOn(),
      [[0, { type: "heard", speaker: "unknown", text: "So what", final: false }]],
      "listening",
    ],
    ["analyzing, a cue: suggestion", liveOn({ turn: awaiting }), [[900, sayCue]], "suggestion"],
    [
      "analyzing, a risk cue: recover",
      liveOn({ turn: awaiting }),
      [[900, { type: "cue", cue: RISK }]],
      "recover",
    ],
    [
      "analyzing, decided theirs: still analyzing",
      liveOn({ turn: awaiting }),
      [[900, heard(QUESTION, "them")]],
      "analyzing",
    ],
    [
      "analyzing, decided the wearer's: listening",
      liveOn({ turn: awaiting }),
      [[900, heard(QUESTION, "me")]],
      "listening",
    ],
    [
      "analyzing, a tick at 5999 ms: analyzing",
      liveOn({ turn: awaiting }),
      [[5999, "tick"]],
      "analyzing",
    ],
    [
      "analyzing, a tick at 6000 ms: listening",
      liveOn({ turn: awaiting }),
      [[6000, "tick"]],
      "listening",
    ],
    ["listening, a tap: analyzing", liveOn(), [[0, "tap"]], "analyzing"],
    [
      "a tap, then a cue: suggestion",
      liveOn(),
      [
        [0, "tap"],
        [1500, sayCue],
      ],
      "suggestion",
    ],
    [
      "a tap, a tick at 8000 ms: analyzing",
      liveOn(),
      [
        [0, "tap"],
        [8000, "tick"],
      ],
      "analyzing",
    ],
    [
      "a tap, a tick at 8001 ms: listening",
      liveOn(),
      [
        [0, "tap"],
        [8001, "tick"],
      ],
      "listening",
    ],
    [
      "suggestion, a newer line from them: the card stays, and is earlier once it times out",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [
        [1000, heard("Who pays for it?", "unknown")],
        [1900, heard("Who pays for it?", "them")],
        [7000, "tick"],
      ],
      "suggestion_earlier",
    ],
    [
      "suggestion, the wearer's own other line: suggestion again",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [
        [1000, heard("It runs on my phone.", "unknown")],
        [1900, heard("It runs on my phone.", "me")],
      ],
      "suggestion",
    ],
    [
      "suggestion, the wearer says it: the card stays, then used",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [
        [1000, heard("I built a coach that shows the next line to say.", "unknown")],
        [1900, heard("I built a coach that shows the next line to say.", "me")],
      ],
      "used",
    ],
    [
      "suggestion, their next turn ends: the card stays while it is analyzed",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [
        [1000, heard("Who pays for it?", "unknown")],
        [1900, heard("Who pays for it?", "them")],
        [2000, "tick"],
      ],
      "suggestion_earlier",
    ],
    [
      "suggestion, a tap: analyzing at once",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [[300, "tap"]],
      "analyzing",
    ],
    [
      "suggestion, a risk cue 100 ms later: recover at once",
      liveOn({ cue: shown(SAY, NOW_MS, { re: QUESTION }) }),
      [[100, { type: "cue", cue: RISK }]],
      "recover",
    ],
    [
      "used, their next turn ends: analyzing",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }) }),
      [[1000, heard("Who pays for it?", "unknown")]],
      "analyzing",
    ],
    [
      "used, a tick 2999 ms later: used",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }) }),
      [[2999, "tick"]],
      "used",
    ],
    [
      "used, a tick 3000 ms later: listening",
      liveOn({ cue: shown(SAY, NOW_MS, { usedAtMs: NOW_MS }) }),
      [[3000, "tick"]],
      "listening",
    ],
  ])("%s", (_, screen, events, kind) => {
    expect(after(screen, events)).toBe(kind);
  });
});
