import { describe, expect, test } from "vitest";
import type { CueDraft } from "../ports/cue";
import {
  type CueContext,
  type CueEffect,
  type CueEvent,
  type CueState,
  type CueStep,
  IDLE,
  repeatOf,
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
  run: { themVersion: 3, retried: false },
};
const DIRTY_THEM: CueState = {
  kind: "generating_dirty",
  run: { themVersion: 3, retried: false },
};

const HOLDING: CueState = { kind: "holding", draft: ASK, untilMs: 11_000 };

const THEM_SPOKE: CueEvent = { type: "them_spoke" };
const GAP_ENDED: CueEvent = { type: "gap_ended" };
const finished = (draft: CueDraft | null): CueEvent => ({ type: "finished", draft });
const NOTHING: CueEffect = { type: "nothing", stale: false };
const NOTHING_STALE: CueEffect = { type: "nothing", stale: true };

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
      { state: GENERATING_THEM, effects: [{ type: "generate", avoid: [] }] },
    ],
    [
      "idle, them spoke 4 s after the last cue: generate",
      IDLE,
      THEM_SPOKE,
      OLD_CUE,
      { state: GENERATING_THEM, effects: [{ type: "generate", avoid: [] }] },
    ],
    [
      "idle, them spoke inside the gap: generate at once, since the request decides who spoke",
      IDLE,
      THEM_SPOKE,
      RECENT_CUE,
      { state: GENERATING_THEM, effects: [{ type: "generate", avoid: [] }] },
    ],
    [
      "generating, a fresh result inside the gap: held until the gap ends, not dropped",
      GENERATING_THEM,
      finished(ASK),
      RECENT_CUE,
      { state: HOLDING, effects: [{ type: "wait", untilMs: 11_000 }] },
    ],
    [
      "holding, the gap ends: send the held cue",
      HOLDING,
      GAP_ENDED,
      { ...RECENT_CUE, nowMs: 11_000 },
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "holding, another turn ends: send the held cue now and generate for the new turn",
      HOLDING,
      THEM_SPOKE,
      { ...RECENT_CUE, themVersion: 4 },
      {
        state: {
          kind: "generating",
          run: { themVersion: 4, retried: false },
        },
        effects: [
          { type: "cancel_wait" },
          { type: "send", draft: ASK },
          { type: "generate", avoid: [] },
        ],
      },
    ],
    [
      "holding, a late result: ignored",
      HOLDING,
      finished(ASK),
      {},
      { state: HOLDING, effects: [] },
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
      "generating, them spoke: dirty",
      GENERATING_THEM,
      THEM_SPOKE,
      {},
      { state: DIRTY_THEM, effects: [] },
    ],
    [
      "generating, them spoke inside the gap: dirty, so the turn is not dropped",
      GENERATING_THEM,
      THEM_SPOKE,
      RECENT_CUE,
      { state: DIRTY_THEM, effects: [] },
    ],
    [
      "dirty, them spoke again: still dirty",
      DIRTY_THEM,
      THEM_SPOKE,
      {},
      { state: DIRTY_THEM, effects: [] },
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
      { state: IDLE, effects: [NOTHING] },
    ],
    [
      "generating, a repeat of the last cue: dropped",
      GENERATING_THEM,
      finished({ kind: "say", text: "EARLIER CUE." }),
      RECENT_CUE,
      {
        state: IDLE,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "say", text: "EARLIER CUE." },
              of: "Earlier cue.",
              share: 1,
            },
          },
          NOTHING,
        ],
      },
    ],
    [
      "generating, the same ask as a recent cue in new words: dropped",
      GENERATING_THEM,
      finished({ kind: "ask", text: "Ask what qualities his team looks for in interns?" }),
      { earlier: ["Ask what his team looks for in interns."] },
      {
        state: IDLE,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "ask", text: "Ask what qualities his team looks for in interns?" },
              of: "Ask what his team looks for in interns.",
              share: 0.75,
            },
          },
          NOTHING,
        ],
      },
    ],
    [
      "generating, stale result: discarded",
      GENERATING_THEM,
      finished(ASK),
      THEM_SAID_MORE,
      {
        state: IDLE,
        effects: [{ type: "drop", dropped: { reason: "stale", draft: ASK } }, NOTHING_STALE],
      },
    ],
    [
      "dirty, stale result: generate once more with the newest transcript",
      DIRTY_THEM,
      finished(ASK),
      THEM_SAID_MORE,
      {
        state: {
          kind: "generating",
          run: { themVersion: 4, retried: false },
        },
        effects: [
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "generate", avoid: [] },
        ],
      },
    ],
    [
      "dirty, stale result inside the gap: generate at once",
      DIRTY_THEM,
      finished(ASK),
      { ...THEM_SAID_MORE, ...RECENT_CUE },
      {
        state: {
          kind: "generating",
          run: { themVersion: 4, retried: false },
        },
        effects: [
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "generate", avoid: [] },
        ],
      },
    ],
    [
      "dirty, fresh result: send it, with no request for the turn that ended while it ran",
      DIRTY_THEM,
      finished(ASK),
      {},
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "dirty, fresh empty result: nothing",
      DIRTY_THEM,
      finished(null),
      {},
      { state: IDLE, effects: [NOTHING] },
    ],
    ["idle, a late result: ignored", IDLE, finished(ASK), {}, { state: IDLE, effects: [] }],
  ])("%s", (_label, state, event, context, expected) => {
    expect(stepCue(state, event, { ...CONTEXT, ...context })).toEqual(expected);
  });
});

describe("stepCue with a planned line that may be retried", () => {
  const REPEATING = { ...CONTEXT, earlier: ["Say StudyLoop ships every week."] };
  const repeat: CueDraft = { kind: "say", text: "StudyLoop ships every week." };
  const dropped: CueEffect = {
    type: "drop",
    dropped: {
      reason: "repeat",
      draft: repeat,
      of: "Say StudyLoop ships every week.",
      share: 1,
    },
  };
  const retryable: CueEvent = { type: "finished", draft: repeat, retryRepeat: true };

  test("a repeat on a first try is retried once, told the line it repeated and itself", () => {
    expect(stepCue(GENERATING_THEM, retryable, REPEATING)).toEqual({
      state: { kind: "generating", run: { themVersion: 3, retried: true } },
      effects: [
        dropped,
        {
          type: "generate",
          avoid: ["Say StudyLoop ships every week.", "StudyLoop ships every week."],
        },
      ],
    });
  });

  test("a repeat on the retry ends with nothing", () => {
    const retrying: CueState = {
      kind: "generating",
      run: { themVersion: 3, retried: true },
    };
    expect(stepCue(retrying, retryable, REPEATING)).toEqual({
      state: IDLE,
      effects: [dropped, NOTHING],
    });
  });

  test("without the flag a repeat is dropped as before", () => {
    expect(stepCue(GENERATING_THEM, finished(repeat), REPEATING)).toEqual({
      state: IDLE,
      effects: [dropped, NOTHING],
    });
  });
});

describe("stepCue with a prepared answer", () => {
  const PREPARED: CueDraft = { kind: "say", text: "StudyLoop has 1,200 weekly users." };
  const prepared: CueEvent = { type: "prepared", draft: PREPARED };

  test.each<[string, CueState, CueStep]>([
    ["idle: sent at once", IDLE, { state: IDLE, effects: [{ type: "send", draft: PREPARED }] }],
    [
      "holding: sent at once, and the held cue dropped as stale",
      HOLDING,
      {
        state: IDLE,
        effects: [
          { type: "cancel_wait" },
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "send", draft: PREPARED },
        ],
      },
    ],
    [
      "generating: sent at once, and the request runs on",
      GENERATING_THEM,
      { state: GENERATING_THEM, effects: [{ type: "send", draft: PREPARED }] },
    ],
    [
      "dirty: sent at once, and the run stays dirty",
      DIRTY_THEM,
      { state: DIRTY_THEM, effects: [{ type: "send", draft: PREPARED }] },
    ],
  ])("%s, inside the gap after the last cue", (_label, state, expected) => {
    expect(stepCue(state, prepared, { ...CONTEXT, ...RECENT_CUE })).toEqual(expected);
  });
});

// The owner's session showed variants of one ask and of one self-description again and again.
const ASK_VARIANTS = [
  "Who should I talk to about the intern program at Cloudflare?",
  "Could you point me to the right person for the Cloudflare internship program?",
  "Who runs the intern program on your team?",
  "Is there someone on the agents team I should talk to about interning?",
];

const SELF_VARIANTS = [
  "I build computer-use and search agents at TurboML.",
  "At TurboML I work on computer-use agents and search agents.",
  "I'm building search and computer-use agents at TurboML, so retries matter to me.",
];

// Each variant against every line before it, so a run of variants keeps only the first.
function collapse(lines: readonly string[]): string[] {
  const kept: string[] = [];
  const seen: string[] = [];
  for (const line of lines) {
    if (repeatOf(line, seen) === null) kept.push(line);
    seen.push(line);
  }
  return kept;
}

describe("repeatOf", () => {
  test("the four ask variants collapse to the first", () => {
    expect(collapse(ASK_VARIANTS)).toEqual([ASK_VARIANTS[0]]);
  });

  test("the three self-descriptions collapse to the first", () => {
    expect(collapse(SELF_VARIANTS)).toEqual([SELF_VARIANTS[0]]);
  });

  test("the session's cues collapse to one ask and one self-description, in any order", () => {
    const session = [
      SELF_VARIANTS[0],
      ASK_VARIANTS[0],
      SELF_VARIANTS[1],
      ASK_VARIANTS[1],
      ASK_VARIANTS[2],
      SELF_VARIANTS[2],
      ASK_VARIANTS[3],
    ].flatMap((line) => (line === undefined ? [] : [line]));
    expect(collapse(session)).toEqual([SELF_VARIANTS[0], ASK_VARIANTS[0]]);
  });

  test.each<[string, string[], string | null]>([
    [
      "Ask what his team looks for in interns.",
      ["Ask what his team looks for in interns."],
      "Ask what his team looks for in interns.",
    ],
    [
      "Which Cloudflare team helps agent developers manage bursty traffic?",
      ["Which Cloudflare team works on helping agent developers manage postage traffic and retry?"],
      "Which Cloudflare team works on helping agent developers manage postage traffic and retry?",
    ],
    [
      "How do you keep one tenant's retries from starving the others?",
      SELF_VARIANTS.concat(ASK_VARIANTS),
      null,
    ],
    [
      "Ask how the shared budget handles a runaway loop.",
      ["Which Cloudflare team works on helping agent developers manage bursty traffic?"],
      null,
    ],
    [
      "Mention StudyLoop's 1,200 weekly users.",
      ["Say StudyLoop has 1,200 weekly users."],
      "Say StudyLoop has 1,200 weekly users.",
    ],
    ["Mention StudyLoop's 1,200 weekly users.", ["Say StudyLoop has users."], null],
    ["Ask him.", ["Ask her."], null],
    ["Ask what his team looks for.", [], null],
  ])("%j against %j is %j", (text, earlier, repeated) => {
    expect(repeatOf(text, earlier)?.of ?? null).toBe(repeated);
  });

  test.each<[string, string, string[], string | null]>([
    ["the same memory cue", "Cite 40ms p95 proof", ["Cite 40ms p95 proof"], "Cite 40ms p95 proof"],
    [
      "a memory cue in new words",
      "Cite p95 40ms latency",
      ["Cite 40ms p95 proof"],
      "Cite 40ms p95 proof",
    ],
    [
      "a one-word point the earlier cue already made",
      "Make the internship ask",
      ["Internship next summer?"],
      "Internship next summer?",
    ],
    [
      "two asks that share only the quarter",
      "Ask their Q3 bottleneck",
      ["Ask about Q3 budget"],
      null,
    ],
    [
      "two points that share only the company and the verb",
      "Mention Stripe hiring freeze",
      ["Mention Stripe migration win"],
      null,
    ],
    [
      "an ask that shares only the company with a point",
      "Ask about Stripe roadmap",
      ["Mention Stripe migration win"],
      null,
    ],
  ])("memory cues: %s", (_label, text, earlier, repeated) => {
    expect(repeatOf(text, earlier)?.of ?? null).toBe(repeated);
  });

  test("names the first line repeated and the share of words it shares", () => {
    const earlier = [
      "Mention the replay demo.",
      "Three TurboML teams run it in CI.",
      "Say TurboML runs it in CI.",
    ];
    expect(repeatOf("Say three TurboML teams run it in CI, and ask for a pilot.", earlier)).toEqual(
      { of: "Three TurboML teams run it in CI.", share: 5 / 7 },
    );
    expect(repeatOf("Ask what Copilot is missing.", earlier)).toBe(null);
  });
});
