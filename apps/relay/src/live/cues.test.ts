import { describe, expect, test } from "vitest";
import type { CueDraft } from "../ports/cue";
import {
  COVERED,
  type CueContext,
  type CueEffect,
  type CueEvent,
  type CueState,
  type CueStep,
  type EarlierLine,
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

const cue = (text: string): EarlierLine => ({ from: "cue", text });
const said = (text: string): EarlierLine => ({ from: "said", text });

const GENERATING_THEM: CueState = {
  kind: "generating",
  run: { trigger: "them_spoke", themVersion: 3, retried: false },
};
const GENERATING_REQUEST: CueState = {
  kind: "generating",
  run: { trigger: "requested", themVersion: 3, retried: false },
};
const DIRTY_THEM: CueState = {
  kind: "generating_dirty",
  run: { trigger: "them_spoke", themVersion: 3, retried: false },
  next: "them_spoke",
};
const DIRTY_REQUEST: CueState = {
  kind: "generating_dirty",
  run: { trigger: "them_spoke", themVersion: 3, retried: false },
  next: "requested",
};

const RETRYING: CueState = {
  kind: "generating",
  run: { trigger: "requested", themVersion: 3, retried: true },
};

const HOLDING: CueState = { kind: "holding", draft: ASK, untilMs: 11_000 };

const THEM_SPOKE: CueEvent = { type: "trigger", trigger: "them_spoke" };
const GAP_ENDED: CueEvent = { type: "gap_ended" };
const REQUESTED: CueEvent = { type: "trigger", trigger: "requested" };
const finished = (draft: CueDraft | null): CueEvent => ({ type: "finished", draft });
const NOTHING: CueEffect = { type: "nothing", stale: false };
const NOTHING_STALE: CueEffect = { type: "nothing", stale: true };

const RECENT_CUE: Partial<CueContext> = { lastCueAtMs: 7_000, earlier: [cue("Earlier cue.")] };
const OLD_CUE: Partial<CueContext> = { lastCueAtMs: 6_000, earlier: [cue("Earlier cue.")] };
const THEM_SAID_MORE: Partial<CueContext> = { themVersion: 4 };

describe("stepCue", () => {
  test.each<[string, CueState, CueEvent, Partial<CueContext>, CueStep]>([
    [
      "idle, them spoke: generate",
      IDLE,
      THEM_SPOKE,
      {},
      { state: GENERATING_THEM, effects: [{ type: "generate", trigger: "them_spoke", avoid: [] }] },
    ],
    [
      "idle, them spoke 4 s after the last cue: generate",
      IDLE,
      THEM_SPOKE,
      OLD_CUE,
      { state: GENERATING_THEM, effects: [{ type: "generate", trigger: "them_spoke", avoid: [] }] },
    ],
    [
      "idle, them spoke inside the gap: generate at once, since the request decides who spoke",
      IDLE,
      THEM_SPOKE,
      RECENT_CUE,
      { state: GENERATING_THEM, effects: [{ type: "generate", trigger: "them_spoke", avoid: [] }] },
    ],
    [
      "generating, a fresh result inside the gap: held until the gap ends, not dropped",
      GENERATING_THEM,
      finished(ASK),
      RECENT_CUE,
      { state: HOLDING, effects: [{ type: "wait", untilMs: 11_000 }] },
    ],
    [
      "generating, a fresh result for a request inside the gap: sent",
      GENERATING_REQUEST,
      finished(ASK),
      RECENT_CUE,
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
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
          run: { trigger: "them_spoke", themVersion: 4, retried: false },
        },
        effects: [
          { type: "cancel_wait" },
          { type: "send", draft: ASK },
          { type: "generate", trigger: "them_spoke", avoid: [] },
        ],
      },
    ],
    [
      "holding, requested: the held cue answers the tap at once",
      HOLDING,
      REQUESTED,
      RECENT_CUE,
      { state: IDLE, effects: [{ type: "cancel_wait" }, { type: "send", draft: ASK }] },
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
      "idle, requested inside the gap: generate",
      IDLE,
      REQUESTED,
      RECENT_CUE,
      {
        state: GENERATING_REQUEST,
        effects: [{ type: "generate", trigger: "requested", avoid: [] }],
      },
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
      { state: IDLE, effects: [NOTHING] },
    ],
    [
      "generating, no cue for a request: nothing, so the tap is answered",
      GENERATING_REQUEST,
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
              of: cue("Earlier cue."),
              share: 1,
            },
          },
          NOTHING,
        ],
      },
    ],
    [
      "generating, a repeat for a request: one retry told what to avoid",
      GENERATING_REQUEST,
      finished({ kind: "say", text: "earlier cue." }),
      RECENT_CUE,
      {
        state: RETRYING,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "say", text: "earlier cue." },
              of: cue("Earlier cue."),
              share: 1,
            },
          },
          { type: "generate", trigger: "requested", avoid: ["Earlier cue.", "earlier cue."] },
        ],
      },
    ],
    [
      "retrying, a repeat again: covered",
      RETRYING,
      finished({ kind: "say", text: "Earlier cue, again." }),
      RECENT_CUE,
      {
        state: IDLE,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "say", text: "Earlier cue, again." },
              of: cue("Earlier cue."),
              share: 1,
            },
          },
          { type: "send", draft: COVERED },
        ],
      },
    ],
    [
      "retrying, a new cue: sent",
      RETRYING,
      finished(ASK),
      RECENT_CUE,
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "retrying, no cue: nothing for the tap",
      RETRYING,
      finished(null),
      RECENT_CUE,
      { state: IDLE, effects: [NOTHING] },
    ],
    [
      "generating, a cue repeating what the wearer said: dropped",
      GENERATING_THEM,
      finished({ kind: "say", text: "I build search agents at TurboML." }),
      {
        earlier: [
          cue("Earlier cue."),
          said("Yeah, I build computer-use and search agents at TurboML."),
        ],
      },
      {
        state: IDLE,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "say", text: "I build search agents at TurboML." },
              of: said("Yeah, I build computer-use and search agents at TurboML."),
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
      { earlier: [cue("Ask what his team looks for in interns.")] },
      {
        state: IDLE,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "ask", text: "Ask what qualities his team looks for in interns?" },
              of: cue("Ask what his team looks for in interns."),
              share: 0.75,
            },
          },
          NOTHING,
        ],
      },
    ],
    [
      "generating, the same ask in new words for a request: retried",
      GENERATING_REQUEST,
      finished({ kind: "ask", text: "Ask what qualities his team looks for in interns?" }),
      { earlier: [cue("Ask what his team looks for in interns.")] },
      {
        state: RETRYING,
        effects: [
          {
            type: "drop",
            dropped: {
              reason: "repeat",
              draft: { kind: "ask", text: "Ask what qualities his team looks for in interns?" },
              of: cue("Ask what his team looks for in interns."),
              share: 0.75,
            },
          },
          {
            type: "generate",
            trigger: "requested",
            avoid: [
              "Ask what his team looks for in interns.",
              "Ask what qualities his team looks for in interns?",
            ],
          },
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
      "generating, stale result for a request: answered at once",
      GENERATING_REQUEST,
      finished(ASK),
      THEM_SAID_MORE,
      { state: IDLE, effects: [{ type: "send", draft: ASK }] },
    ],
    [
      "dirty, stale result: generate once more with the newest transcript",
      DIRTY_THEM,
      finished(ASK),
      THEM_SAID_MORE,
      {
        state: {
          kind: "generating",
          run: { trigger: "them_spoke", themVersion: 4, retried: false },
        },
        effects: [
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "generate", trigger: "them_spoke", avoid: [] },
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
          run: { trigger: "them_spoke", themVersion: 4, retried: false },
        },
        effects: [
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "generate", trigger: "them_spoke", avoid: [] },
        ],
      },
    ],
    [
      "dirty with a request, stale result inside the gap: generate for the request at once",
      DIRTY_REQUEST,
      finished(ASK),
      { ...THEM_SAID_MORE, ...RECENT_CUE },
      {
        state: {
          kind: "generating",
          run: { trigger: "requested", themVersion: 4, retried: false },
        },
        effects: [
          { type: "drop", dropped: { reason: "stale", draft: ASK } },
          { type: "generate", trigger: "requested", avoid: [] },
        ],
      },
    ],
    [
      "dirty with a request, stale result: generate for the request",
      DIRTY_REQUEST,
      finished(null),
      THEM_SAID_MORE,
      {
        state: {
          kind: "generating",
          run: { trigger: "requested", themVersion: 4, retried: false },
        },
        effects: [{ type: "generate", trigger: "requested", avoid: [] }],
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
      "dirty with a request, fresh empty result: nothing for the tap",
      DIRTY_REQUEST,
      finished(null),
      {},
      { state: IDLE, effects: [NOTHING] },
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
  const REPEATING = { ...CONTEXT, earlier: [said("I ship StudyLoop every week.")] };
  const repeat: CueDraft = { kind: "say", text: "StudyLoop ships every week." };
  const dropped: CueEffect = {
    type: "drop",
    dropped: {
      reason: "repeat",
      draft: repeat,
      of: said("I ship StudyLoop every week."),
      share: 1,
    },
  };
  const retryable: CueEvent = { type: "finished", draft: repeat, retryRepeat: true };

  test("a repeat on a first try is retried once, told the line it repeated and itself", () => {
    expect(stepCue(GENERATING_THEM, retryable, REPEATING)).toEqual({
      state: { kind: "generating", run: { trigger: "them_spoke", themVersion: 3, retried: true } },
      effects: [
        dropped,
        {
          type: "generate",
          trigger: "them_spoke",
          avoid: ["I ship StudyLoop every week.", "StudyLoop ships every week."],
        },
      ],
    });
  });

  test("a repeat on the retry ends with nothing, not COVERED", () => {
    const retrying: CueState = {
      kind: "generating",
      run: { trigger: "them_spoke", themVersion: 3, retried: true },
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
      "dirty: sent at once, and the next request still follows",
      DIRTY_REQUEST,
      { state: DIRTY_REQUEST, effects: [{ type: "send", draft: PREPARED }] },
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
    if (repeatOf(line, seen.map(cue)) === null) kept.push(line);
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
    expect(repeatOf(text, earlier.map(cue))?.of.text ?? null).toBe(repeated);
  });

  test.each<[string, string, EarlierLine[], string | null]>([
    [
      "the same memory cue",
      "Cite 40ms p95 proof",
      [cue("Cite 40ms p95 proof")],
      "Cite 40ms p95 proof",
    ],
    [
      "a memory cue in new words",
      "Cite p95 40ms latency",
      [cue("Cite 40ms p95 proof")],
      "Cite 40ms p95 proof",
    ],
    [
      "a memory cue the wearer already said",
      "Mention Stripe migration win",
      [said("At Stripe I led the payments migration and it was a big win.")],
      "At Stripe I led the payments migration and it was a big win.",
    ],
    [
      "a one-word point the earlier cue already made",
      "Make the internship ask",
      [cue("Internship next summer?")],
      "Internship next summer?",
    ],
    [
      "two asks that share only the quarter",
      "Ask their Q3 bottleneck",
      [cue("Ask about Q3 budget")],
      null,
    ],
    [
      "two points that share only the company and the verb",
      "Mention Stripe hiring freeze",
      [cue("Mention Stripe migration win")],
      null,
    ],
    [
      "an ask that shares only the company with a point",
      "Ask about Stripe roadmap",
      [cue("Mention Stripe migration win")],
      null,
    ],
  ])("memory cues: %s", (_label, text, earlier, repeated) => {
    expect(repeatOf(text, earlier)?.of.text ?? null).toBe(repeated);
  });

  test("names the first line repeated, where it came from, and the share of words it shares", () => {
    const earlier = [
      cue("Mention the replay demo."),
      said("Three teams at TurboML run it in CI, and it caught a regression last week."),
      cue("Three TurboML teams run it in CI."),
    ];
    expect(repeatOf("Say three TurboML teams run it in CI, and ask for a pilot.", earlier)).toEqual(
      {
        of: said("Three teams at TurboML run it in CI, and it caught a regression last week."),
        share: 5 / 7,
      },
    );
    expect(repeatOf("Ask what Copilot is missing.", earlier)).toBe(null);
  });
});
