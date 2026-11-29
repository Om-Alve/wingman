import { cueKeyWords, sharedWith } from "@wingman/shared";
import type { CueDraft } from "../ports/cue";

// themVersion counts the turns that ended and might be the other person's, so a run can tell
// whether they said something after it started. retried marks the one extra attempt a planned
// line gets after repeating an earlier line.
type Run = { themVersion: number; retried: boolean };

// Every request runs at once, because it also decides who spoke. A cue that is ready too soon
// after the last one is held until the gap ends, or until the next turn ends, since by then it
// is the answer the wearer most needs. A run is dirty once another turn ended while it ran.
export type CueState =
  | { kind: "idle" }
  | { kind: "generating"; run: Run }
  | { kind: "generating_dirty"; run: Run }
  | { kind: "holding"; draft: CueDraft; untilMs: number };

// them_spoke: a turn that may be the other person's ended. prepared is the brief's prepared
// answer to the question their turn just asked. retryRepeat gives a line the decider planned one
// retry after a repeat, under the avoid experiment.
export type CueEvent =
  | { type: "them_spoke" }
  | { type: "gap_ended" }
  | { type: "finished"; draft: CueDraft | null; retryRepeat?: true }
  | { type: "prepared"; draft: CueDraft };

// of is the earlier line the lens showed, and share the part of the cue's content words that
// line also has.
export type Repeat = { of: string; share: number };

// A cue the model wrote that was not sent, and why.
export type DroppedCue =
  | ({ reason: "repeat"; draft: CueDraft } & Repeat)
  | { reason: "stale"; draft: CueDraft };

// avoid lists the lines a retry must not repeat; it is empty for a first attempt. nothing ends
// a run that sent no cue with no other run after it; stale says the other person may have said
// more since it started, so a newer request answers what it was asked about.
export type CueEffect =
  | { type: "generate"; avoid: readonly string[] }
  | { type: "wait"; untilMs: number }
  | { type: "cancel_wait" }
  | { type: "send"; draft: CueDraft }
  | { type: "drop"; dropped: DroppedCue }
  | { type: "nothing"; stale: boolean };

export type CueContext = {
  nowMs: number;
  themVersion: number;
  lastCueAtMs: number | null;
  // Every cue sent, oldest first.
  earlier: readonly string[];
  minGapMs: number;
};

export type CueStep = { state: CueState; effects: CueEffect[] };

export const IDLE: CueState = { kind: "idle" };

const REPEAT_SHARE = 0.5;
// A memory cue has two to four key words, so half of them can be one shared name, as with "Ask
// about Stripe roadmap" after "Mention Stripe migration win". A repeat shares two.
const REPEAT_KEY_WORDS = 2;

const stay = (state: CueState): CueStep => ({ state, effects: [] });

function generate(themVersion: number, avoid: readonly string[] = []): CueStep {
  return {
    state: { kind: "generating", run: { themVersion, retried: avoid.length > 0 } },
    effects: [{ type: "generate", avoid }],
  };
}

// The first line the lens showed that a cue says again, if any: half or more of its content words
// are in it, and two of its key words, or the only one either line has. Only lines as short as a
// cue are compared. Whether a cue repeats what the wearer said is the cue model's to judge, from
// the wearer's lines in its request: a turn of the wearer's is long and shares half a cue's words
// whenever the other person asks about the same thing again. On Nov 28 that comparison dropped 19
// of 107 written cues in replay, 13 of which the judge called helpful or acceptable, and 3 a
// repeat.
export function repeatOf(text: string, earlier: readonly string[]): Repeat | null {
  const keys = cueKeyWords(text);
  for (const line of earlier) {
    const share = sharedWith(text, line);
    if (share < REPEAT_SHARE) continue;
    const others = cueKeyWords(line);
    const needed = Math.min(REPEAT_KEY_WORDS, keys.size, others.size);
    if ([...keys].filter((word) => others.has(word)).length >= needed) return { of: line, share };
  }
  return null;
}

function onThemSpoke(state: CueState, context: CueContext): CueStep {
  switch (state.kind) {
    case "idle":
      return generate(context.themVersion);
    // The held cue goes at once, ahead of the request for the turn that just ended.
    case "holding": {
      const step = generate(context.themVersion);
      return {
        state: step.state,
        effects: [{ type: "cancel_wait" }, { type: "send", draft: state.draft }, ...step.effects],
      };
    }
    case "generating":
      return stay({ kind: "generating_dirty", run: state.run });
    case "generating_dirty":
      return stay(state);
  }
}

function onGapEnded(state: CueState): CueStep {
  return state.kind === "holding"
    ? { state: IDLE, effects: [{ type: "send", draft: state.draft }] }
    : stay(state);
}

// A cue waits out the gap after the last cue.
function sendOrHold(draft: CueDraft, context: CueContext): CueStep {
  const { lastCueAtMs, nowMs, minGapMs } = context;
  if (lastCueAtMs === null || nowMs - lastCueAtMs >= minGapMs) {
    return { state: IDLE, effects: [{ type: "send", draft }] };
  }
  const untilMs = lastCueAtMs + minGapMs;
  return { state: { kind: "holding", draft, untilMs }, effects: [{ type: "wait", untilMs }] };
}

// An empty answer sends nothing. A repeat is dropped, and for a line that may be retried it gets
// one retry that is told what to avoid, then nothing.
function answer(
  run: Run,
  retryRepeat: boolean,
  draft: CueDraft | null,
  context: CueContext,
): CueStep {
  const nothing: CueEffect = { type: "nothing", stale: false };
  if (draft === null) return { state: IDLE, effects: [nothing] };
  const repeated = repeatOf(draft.text, context.earlier);
  if (repeated === null) return sendOrHold(draft, context);
  const drop: CueEffect = { type: "drop", dropped: { reason: "repeat", draft, ...repeated } };
  if (!retryRepeat || run.retried) return { state: IDLE, effects: [drop, nothing] };
  const retry = generate(context.themVersion, [repeated.of, draft.text]);
  return { state: retry.state, effects: [drop, ...retry.effects] };
}

// A result is stale once the other person may have said more after its run started. A stale
// result is dropped, and redone when a newer turn made the run dirty.
function onFinished(
  state: CueState,
  draft: CueDraft | null,
  retryRepeat: boolean,
  context: CueContext,
): CueStep {
  if (state.kind === "idle" || state.kind === "holding") return stay(state);
  if (context.themVersion === state.run.themVersion) {
    return answer(state.run, retryRepeat, draft, context);
  }
  const dropped: CueEffect[] =
    draft === null ? [] : [{ type: "drop", dropped: { reason: "stale", draft } }];
  if (state.kind === "generating") {
    return { state: IDLE, effects: [...dropped, { type: "nothing", stale: true }] };
  }
  const step = generate(context.themVersion);
  return { state: step.state, effects: [...dropped, ...step.effects] };
}

// A prepared answer is the newest and most relevant line there is, so it goes at once, whatever
// the gap, and the gap starts again from it. A held cue it would replace at once is dropped as
// stale, and a running request runs on.
function onPrepared(state: CueState, draft: CueDraft): CueStep {
  const send: CueEffect = { type: "send", draft };
  if (state.kind !== "holding") return { state, effects: [send] };
  const dropped: CueEffect = { type: "drop", dropped: { reason: "stale", draft: state.draft } };
  return { state: IDLE, effects: [{ type: "cancel_wait" }, dropped, send] };
}

export function stepCue(state: CueState, event: CueEvent, context: CueContext): CueStep {
  switch (event.type) {
    case "them_spoke":
      return onThemSpoke(state, context);
    case "gap_ended":
      return onGapEnded(state);
    case "finished":
      return onFinished(state, event.draft, event.retryRepeat === true, context);
    case "prepared":
      return onPrepared(state, event.draft);
  }
}
