import { describe, expect, test } from "vitest";
import type { CueDraft } from "../ports/cue";
import {
  type CueContext,
  type CueEvent,
  type CueState,
  type CueStep,
  contentWords,
  IDLE,
  NOTHING_NEW,
  repeatsEarlier,
  stepCue,
} from "./cues";

const CONTEXT: CueContext = {
  nowMs: 10_000,
  themVersion: 3,
  lastCueAtMs: null,
  earlier: [],
  minGapMs: 4_000,
};

const ASK: CueDraft = { kind: "ask", text: "Ask what his team looks for in interns." };

const GENERATING_THEM: CueState = {
  kind: "generating",
  run: { trigger: "them_spoke", themVersion: 3 },
};
const GENERATING_REQUEST: CueState = {
  kind: "generating",
  run: { trigger: "requested", themVersion: 3 },
};
const DIRTY_THEM: CueState = {
  kind: "generating_dirty",
  run: { trigger: "them_spoke", themVersion: 3 },
  next: "them_spoke",
};
const DIRTY_REQUEST: CueState = {
  kind: "generating_dirty",
  run: { trigger: "them_spoke", themVersion: 3 },
  next: "requested",
};

const WAITING: CueState = { kind: "waiting", untilMs: 11_000 };

const THEM_SPOKE: CueEvent = { type: "trigger", trigger: "them_spoke" };
const GAP_ENDED: CueEvent = { type: "gap_ended" };
const REQUESTED: CueEvent = { type: "trigger", trigger: "requested" };
const finished = (draft: CueDraft | null): CueEvent => ({ type: "finished", draft });

const RECENT_CUE: Partial<CueContext> = { lastCueAtMs: 7_000, earlier: ["Earlier cue."] };
const OLD_CUE: Partial<CueContext> = { lastCueAtMs: 6_000, earlier: ["Earlier cue."] };
const THEM_SAID_MORE: Partial<CueContext> = { themVersion: 4 };

describe("stepCue", () => {
  test.each<[string, CueState, CueEvent, Partial<CueContext>, CueStep]>([
    [
      "idle, them spoke: generate",
      IDLE,
      THEM_SPOKE,
      {},
      { state: GENERATING_THEM, effects: [{ type: "generate", trigger: "them_spoke" }] },
    ],
    [
      "idle, them spoke 4 s after the last cue: generate",
      IDLE,
      THEM_SPOKE,
      OLD_CUE,
      { state: GENERATING_THEM, effects: [{ type: "generate", trigger: "them_spoke" }] },
    ],
    [
      "idle, them spoke inside the gap: deferred to the end of the gap, not dropped",
      IDLE,
      THEM_SPOKE,
      RECENT_CUE,
      { state: WAITING, effects: [{ type: "wait", untilMs: 11_000 }] },
    ],
    [
      "waiting, them spoke again: still one deferred run",
      WAITING,
      THEM_SPOKE,
      RECENT_CUE,
      { state: WAITING, effects: [] },
    ],
    [
      "waiting, the gap ends: generate with the newest transcript",
      WAITING,
      GAP_ENDED,
      { ...RECENT_CUE, nowMs: 11_000, themVersion: 5 },
      {
        state: { kind: "generating", run: { trigger: "them_spoke", themVersion: 5 } },
        effects: [{ type: "generate", trigger: "them_spoke" }],
      },
    ],
    [
      "waiting, requested: the request runs at once and replaces the deferred run",
      WAITING,
      REQUESTED,
      RECENT_CUE,
      {
        state: GENERATING_REQUEST,
        effects: [{ type: "cancel_wait" }, { type: "generate", trigger: "requested" }],
      },
    ],
    [
      "waiting, a late result: ignored",
      WAITING,
      finished(ASK),
      {},
      { state: WAITING, effects: [] },
    ],
    ["idle, a stale gap end: ignored", IDLE, GAP_ENDED, {}, { state: IDLE, effects: [] }],
    [
      "generating, a stale gap end: ignored",
      GENERATING_THEM,
      GAP_ENDED,
      {},
      { state: GENERATING_THEM, effects: [] },
    ],
    [
      "idle, requested inside the gap: generate",
      IDLE,
      REQUESTED,
      RECENT_CUE,
      { state: GENERATING_REQUEST, effects: [{ type: "generate", trigger: "requested" }] },
    ],
    [
      "generating, them spoke: dirty",
      GENERATING_THEM,
      THEM_SPOKE,
      {},
      { state: DIRTY_THEM, effects: [] },
    ],
    [
      "generating, requested: dirty with a request",
      GENERATING_THEM,
      REQUESTED,
      {},
      { state: DIRTY_REQUEST, effects: [] },
    ],
    [
      "generating, them spoke inside the gap: dirty, so the turn is not dropped",
      GENERATING_THEM,
      THEM_SPOKE,
      RECENT_CUE,
      { state: DIRTY_THEM, effects: [] },
    ],
    [
      "dirty, them spoke after a request: the request stays",
      DIRTY_REQUEST,
      THEM_SPOKE,
      {},
      { state: DIRTY_REQUEST, effects: [] },
    ],
    [
      "dirty, requested: the request wins",
      DIRTY_THEM,
      REQUESTED,
      {},
      { state: DIRTY_REQUEST, effects: [] },
    ],
    [
      "generating, a fresh result: send it",
      GENERATING_THEM,
      finished(ASK),
      {},
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "generating, no cue for the other person: nothing",
      GENERATING_THEM,
      finished(null),
      {},
      { state: IDLE, effects: [] },
    ],
    [
      "generating, no cue for a request: nothing new",
      GENERATING_REQUEST,
      finished(null),
      {},
      { state: IDLE, effects: [{ type: "send", draft: NOTHING_NEW }] },
    ],
    [
      "generating, a repeat of the last cue: dropped",
      GENERATING_THEM,
      finished({ kind: "say", text: "EARLIER CUE." }),
      RECENT_CUE,
      { state: IDLE, effects: [{ type: "drop", reason: "repeat" }] },
    ],
    [
      "generating, a repeat for a request: nothing new",
      GENERATING_REQUEST,
      finished({ kind: "say", text: "earlier cue." }),
      RECENT_CUE,
      {
        state: IDLE,
        effects: [
          { type: "drop", reason: "repeat" },
          { type: "send", draft: NOTHING_NEW },
        ],
      },
    ],
    [
      "generating, the same ask as a recent cue in new words: dropped",
      GENERATING_THEM,
      finished({ kind: "ask", text: "Ask what qualities his team looks for in interns?" }),
      { earlier: ["Ask what his team looks for in interns."] },
      { state: IDLE, effects: [{ type: "drop", reason: "repeat" }] },
    ],
    [
      "generating, the same ask in new words for a request: sent",
      GENERATING_REQUEST,
      finished({ kind: "ask", text: "Ask what qualities his team looks for in interns?" }),
      { earlier: ["Ask what his team looks for in interns."] },
      {
        state: IDLE,
        effects: [
          {
            type: "send",
            draft: { kind: "ask", text: "Ask what qualities his team looks for in interns?" },
          },
        ],
      },
    ],
    [
      "generating, stale result: discarded",
      GENERATING_THEM,
      finished(ASK),
      THEM_SAID_MORE,
      { state: IDLE, effects: [{ type: "drop", reason: "stale" }] },
    ],
    [
      "generating, stale result for a request: generate again",
      GENERATING_REQUEST,
      finished(ASK),
      THEM_SAID_MORE,
      {
        state: { kind: "generating", run: { trigger: "requested", themVersion: 4 } },
        effects: [
          { type: "drop", reason: "stale" },
          { type: "generate", trigger: "requested" },
        ],
      },
    ],
    [
      "dirty, stale result: generate once more with the newest transcript",
      DIRTY_THEM,
      finished(ASK),
      THEM_SAID_MORE,
      {
        state: { kind: "generating", run: { trigger: "them_spoke", themVersion: 4 } },
        effects: [
          { type: "drop", reason: "stale" },
          { type: "generate", trigger: "them_spoke" },
        ],
      },
    ],
    [
      "dirty, stale result inside the gap: wait for the gap to end",
      DIRTY_THEM,
      finished(ASK),
      { ...THEM_SAID_MORE, ...RECENT_CUE },
      {
        state: WAITING,
        effects: [
          { type: "drop", reason: "stale" },
          { type: "wait", untilMs: 11_000 },
        ],
      },
    ],
    [
      "dirty with a request, stale result inside the gap: generate for the request at once",
      DIRTY_REQUEST,
      finished(ASK),
      { ...THEM_SAID_MORE, ...RECENT_CUE },
      {
        state: { kind: "generating", run: { trigger: "requested", themVersion: 4 } },
        effects: [
          { type: "drop", reason: "stale" },
          { type: "generate", trigger: "requested" },
        ],
      },
    ],
    [
      "dirty with a request, stale result: generate for the request",
      DIRTY_REQUEST,
      finished(null),
      THEM_SAID_MORE,
      {
        state: { kind: "generating", run: { trigger: "requested", themVersion: 4 } },
        effects: [{ type: "generate", trigger: "requested" }],
      },
    ],
    [
      "dirty with a request, fresh result: it answers the request",
      DIRTY_REQUEST,
      finished(ASK),
      {},
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "dirty with a request, fresh empty result: nothing new",
      DIRTY_REQUEST,
      finished(null),
      {},
      { state: IDLE, effects: [{ type: "send", draft: NOTHING_NEW }] },
    ],
    [
      "dirty, fresh empty result: nothing",
      DIRTY_THEM,
      finished(null),
      {},
      { state: IDLE, effects: [] },
    ],
    ["idle, a late result: ignored", IDLE, finished(ASK), {}, { state: IDLE, effects: [] }],
  ])("%s", (_label, state, event, context, expected) => {
    expect(stepCue(state, event, { ...CONTEXT, ...context })).toEqual(expected);
  });
});

describe("repeatsEarlier", () => {
  test.each<[string, string[], boolean]>([
    ["Ask what his team looks for in interns.", ["Ask what his team looks for in interns."], true],
    [
      "What does his team look for in an intern?",
      ["Ask what his team looks for in interns."],
      false,
    ],
    [
      "Ask which qualities his team looks for in interns.",
      ["Ask what his team looks for in interns."],
      true,
    ],
    ["Ask about the Swift Student Challenge.", ["Ask what his team looks for in interns."], false],
    ["Mention StudyLoop's 1,200 weekly users.", ["Say StudyLoop has 1,200 weekly users."], true],
    ["Mention StudyLoop's 1,200 weekly users.", ["Say StudyLoop has users."], false],
    [
      "Ask what his team looks for in interns.",
      ["Ask what his team looks for in interns.", "a", "b", "c"],
      false,
    ],
    [
      "Ask what his team looks for in interns.",
      ["x", "Ask what his team looks for in interns.", "b", "c"],
      true,
    ],
    ["Ask him.", ["Ask her."], false],
    ["Ask what his team looks for.", [], false],
  ])("%j against %j is %s", (text, earlier, repeats) => {
    expect(repeatsEarlier(text, earlier)).toBe(repeats);
  });

  test("content words drop filler and punctuation", () => {
    expect([...contentWords("Ask him: what does YOUR team look for, in interns?")]).toEqual([
      "team",
      "look",
      "interns",
    ]);
  });
});
