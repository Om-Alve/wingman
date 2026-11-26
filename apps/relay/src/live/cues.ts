import type { CueDraft, CueTrigger } from "../ports/cue";

// themVersion counts the other person's final segments, so a run can tell whether they said
// something after it started.
type Run = { trigger: CueTrigger; themVersion: number };

export type CueState =
  | { kind: "idle" }
  | { kind: "generating"; run: Run }
  | { kind: "generating_dirty"; run: Run; next: CueTrigger };

export type CueEvent =
  | { type: "trigger"; trigger: CueTrigger }
  | { type: "finished"; draft: CueDraft | null };

export type CueEffect =
  | { type: "generate"; trigger: CueTrigger }
  | { type: "send"; draft: CueDraft };

export type CueContext = {
  nowMs: number;
  themVersion: number;
  lastCueAtMs: number | null;
  previousText: string | null;
  minGapMs: number;
};

export type CueStep = { state: CueState; effects: CueEffect[] };

export const IDLE: CueState = { kind: "idle" };

export const NOTHING_NEW: CueDraft = { kind: "steer", text: "Nothing new. Keep going." };

const stay = (state: CueState): CueStep => ({ state, effects: [] });

function generate(trigger: CueTrigger, themVersion: number): CueStep {
  return {
    state: { kind: "generating", run: { trigger, themVersion } },
    effects: [{ type: "generate", trigger }],
  };
}

// A request from the wearer outranks the other person finishing a turn.
function merge(a: CueTrigger, b: CueTrigger): CueTrigger {
  return a === "requested" || b === "requested" ? "requested" : "them_spoke";
}

function tooSoon(trigger: CueTrigger, context: CueContext): boolean {
  return (
    trigger === "them_spoke" &&
    context.lastCueAtMs !== null &&
    context.nowMs - context.lastCueAtMs < context.minGapMs
  );
}

function isRepeat(draft: CueDraft, previousText: string | null): boolean {
  return previousText !== null && draft.text.toLowerCase() === previousText.toLowerCase();
}

function onTrigger(state: CueState, trigger: CueTrigger, context: CueContext): CueStep {
  if (tooSoon(trigger, context)) return stay(state);
  switch (state.kind) {
    case "idle":
      return generate(trigger, context.themVersion);
    case "generating":
      return stay({ kind: "generating_dirty", run: state.run, next: trigger });
    case "generating_dirty":
      return stay({ ...state, next: merge(state.next, trigger) });
  }
}

// A result is stale once the other person said more after its run started. A request is never
// left without an answer: a stale run is redone, and an empty one becomes NOTHING_NEW.
function onFinished(state: CueState, draft: CueDraft | null, context: CueContext): CueStep {
  if (state.kind === "idle") return stay(state);
  const dirty = state.kind === "generating_dirty";
  const requested = state.run.trigger === "requested" || (dirty && state.next === "requested");
  if (context.themVersion !== state.run.themVersion) {
    if (!dirty && !requested) return stay(IDLE);
    return generate(requested ? "requested" : "them_spoke", context.themVersion);
  }
  const usable = draft !== null && !isRepeat(draft, context.previousText) ? draft : null;
  const answer = usable ?? (requested ? NOTHING_NEW : null);
  return { state: IDLE, effects: answer === null ? [] : [{ type: "send", draft: answer }] };
}

export function stepCue(state: CueState, event: CueEvent, context: CueContext): CueStep {
  return event.type === "trigger"
    ? onTrigger(state, event.trigger, context)
    : onFinished(state, event.draft, context);
}
