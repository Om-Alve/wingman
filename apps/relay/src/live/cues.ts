import { cueKeyWords, sharedWith } from "@backchannel/shared";
import type { CueDraft, CueTrigger } from "../ports/cue";

// themVersion counts the turns that ended and might be the other person's, so a run can tell
// whether they said something after it started. retried marks the one extra attempt a
// requested cue, or a retried planned line, gets after repeating an earlier line.
type Run = { trigger: CueTrigger; themVersion: number; retried: boolean };

// Every request runs at once, because it also decides who spoke. A cue for the other person
// that is ready too soon after the last one is held until the gap ends, or until the next turn
// ends, since by then it is the answer the wearer most needs.
export type CueState =
  | { kind: "idle" }
  | { kind: "generating"; run: Run }
  | { kind: "generating_dirty"; run: Run; next: CueTrigger }
  | { kind: "holding"; draft: CueDraft; untilMs: number };

// prepared is the brief's prepared answer to the question their turn just asked. retryRepeat
// gives a line the decider planned the one retry after a repeat that a tap gets, under the avoid
// experiment.
export type CueEvent =
  | { type: "trigger"; trigger: CueTrigger }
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
  | { type: "generate"; trigger: CueTrigger; avoid: readonly string[] }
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

export const COVERED: CueDraft = {
  kind: "steer",
  text: "Covered. Listen, follow their point",
};

const REPEAT_SHARE = 0.5;
// A memory cue has two to four key words, so half of them can be one shared name, as with "Ask
// about Stripe roadmap" after "Mention Stripe migration win". A repeat shares two.
const REPEAT_KEY_WORDS = 2;

const stay = (state: CueState): CueStep => ({ state, effects: [] });

function generate(
  trigger: CueTrigger,
  themVersion: number,
  avoid: readonly string[] = [],
): CueStep {
  return {
    state: { kind: "generating", run: { trigger, themVersion, retried: avoid.length > 0 } },
    effects: [{ type: "generate", trigger, avoid }],
  };
}

// A request from the wearer outranks the other person finishing a turn.
function merge(a: CueTrigger, b: CueTrigger): CueTrigger {
  return a === "requested" || b === "requested" ? "requested" : "them_spoke";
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

function onTrigger(state: CueState, trigger: CueTrigger, context: CueContext): CueStep {
  switch (state.kind) {
    case "idle":
      return generate(trigger, context.themVersion);
    // A tap is answered at once by the held cue.
    case "holding": {
      const flush: CueEffect[] = [{ type: "cancel_wait" }, { type: "send", draft: state.draft }];
      if (trigger === "requested") return { state: IDLE, effects: flush };
      const step = generate(trigger, context.themVersion);
      return { state: step.state, effects: [...flush, ...step.effects] };
    }
    case "generating":
      return stay({ kind: "generating_dirty", run: state.run, next: trigger });
    case "generating_dirty":
      return stay({ ...state, next: merge(state.next, trigger) });
  }
}

function onGapEnded(state: CueState): CueStep {
  return state.kind === "holding"
    ? { state: IDLE, effects: [{ type: "send", draft: state.draft }] }
    : stay(state);
}

// The other person's cue waits out the gap after the last cue. The wearer's request does not.
function sendOrHold(draft: CueDraft, requested: boolean, context: CueContext): CueStep {
  const { lastCueAtMs, nowMs, minGapMs } = context;
  if (requested || lastCueAtMs === null || nowMs - lastCueAtMs >= minGapMs) {
    return { state: IDLE, effects: [{ type: "send", draft }] };
  }
  const untilMs = lastCueAtMs + minGapMs;
  return { state: { kind: "holding", draft, untilMs }, effects: [{ type: "wait", untilMs }] };
}

// An empty answer sends nothing. A repeat for a request gets one retry that is told what to
// avoid, then COVERED. A repeat for a line that may be retried gets one retry, then nothing.
// Other repeats are dropped.
function answer(
  run: Run,
  requested: boolean,
  retryRepeat: boolean,
  draft: CueDraft | null,
  context: CueContext,
): CueStep {
  if (draft === null) {
    return { state: IDLE, effects: [{ type: "nothing", stale: false }] };
  }
  const repeated = repeatOf(draft.text, context.earlier);
  if (repeated === null) return sendOrHold(draft, requested, context);
  const drop: CueEffect = { type: "drop", dropped: { reason: "repeat", draft, ...repeated } };
  const nothing: CueEffect = { type: "nothing", stale: false };
  if (!requested && !retryRepeat) return { state: IDLE, effects: [drop, nothing] };
  if (run.retried) {
    return { state: IDLE, effects: [drop, requested ? { type: "send", draft: COVERED } : nothing] };
  }
  const retry = generate(requested ? "requested" : "them_spoke", context.themVersion, [
    repeated.of,
    draft.text,
  ]);
  return { state: retry.state, effects: [drop, ...retry.effects] };
}

// A result is stale once the other person may have said more after its run started. A stale
// result for the other person's turn is dropped, and redone when a newer turn made the run
// dirty. The wearer's own request is answered all the same, since a turn that has only just
// ended may be the wearer's.
function onFinished(
  state: CueState,
  draft: CueDraft | null,
  retryRepeat: boolean,
  context: CueContext,
): CueStep {
  if (state.kind === "idle" || state.kind === "holding") return stay(state);
  const dirty = state.kind === "generating_dirty";
  const requested = state.run.trigger === "requested" || (dirty && state.next === "requested");
  if (context.themVersion !== state.run.themVersion && state.run.trigger !== "requested") {
    const dropped: CueEffect[] =
      draft === null ? [] : [{ type: "drop", dropped: { reason: "stale", draft } }];
    if (!dirty && !requested) {
      return { state: IDLE, effects: [...dropped, { type: "nothing", stale: true }] };
    }
    const step = generate(requested ? "requested" : "them_spoke", context.themVersion);
    return { state: step.state, effects: [...dropped, ...step.effects] };
  }
  return answer(state.run, requested, retryRepeat, draft, context);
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
    case "trigger":
      return onTrigger(state, event.trigger, context);
    case "gap_ended":
      return onGapEnded(state);
    case "finished":
      return onFinished(state, event.draft, event.retryRepeat === true, context);
    case "prepared":
      return onPrepared(state, event.draft);
  }
}
