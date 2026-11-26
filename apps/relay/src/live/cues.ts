import type { CueDraft, CueTrigger } from "../ports/cue";

// themVersion counts the other person's final segments, so a run can tell whether they said
// something after it started.
type Run = { trigger: CueTrigger; themVersion: number };

// A turn that ends too soon after the last cue waits for the gap to end instead of being
// dropped, and then runs once with the newest transcript.
export type CueState =
  | { kind: "idle" }
  | { kind: "waiting"; untilMs: number }
  | { kind: "generating"; run: Run }
  | { kind: "generating_dirty"; run: Run; next: CueTrigger };

export type CueEvent =
  | { type: "trigger"; trigger: CueTrigger }
  | { type: "gap_ended" }
  | { type: "finished"; draft: CueDraft | null };

// Why a cue the model wrote was not sent.
export type DropReason = "repeat" | "stale";

export type CueEffect =
  | { type: "generate"; trigger: CueTrigger }
  | { type: "wait"; untilMs: number }
  | { type: "cancel_wait" }
  | { type: "send"; draft: CueDraft }
  | { type: "drop"; reason: DropReason };

export type CueContext = {
  nowMs: number;
  themVersion: number;
  lastCueAtMs: number | null;
  // The texts of the cues already sent, oldest first.
  earlier: readonly string[];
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

// A request runs at once. The other person's turn runs at once unless the last cue is too recent.
function startOrWait(trigger: CueTrigger, context: CueContext): CueStep {
  const { lastCueAtMs, nowMs, minGapMs } = context;
  if (trigger === "requested" || lastCueAtMs === null || nowMs - lastCueAtMs >= minGapMs) {
    return generate(trigger, context.themVersion);
  }
  const untilMs = lastCueAtMs + minGapMs;
  return { state: { kind: "waiting", untilMs }, effects: [{ type: "wait", untilMs }] };
}

const SIMILAR_SHARE = 0.7;
const SIMILAR_WINDOW = 3;

const FILLER_WORDS = new Set([
  "a",
  "about",
  "an",
  "and",
  "any",
  "are",
  "ask",
  "at",
  "be",
  "can",
  "could",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "he",
  "her",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "she",
  "so",
  "that",
  "the",
  "their",
  "them",
  "they",
  "this",
  "to",
  "was",
  "we",
  "what",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

export function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word !== "" && !FILLER_WORDS.has(word)),
  );
}

// A cue that shares most of its content words with one of the last few cues asks the same thing.
export function repeatsEarlier(text: string, earlier: readonly string[]): boolean {
  const words = contentWords(text);
  if (words.size === 0) return false;
  return earlier.slice(-SIMILAR_WINDOW).some((previous) => {
    const before = contentWords(previous);
    const shared = [...words].filter((word) => before.has(word)).length;
    return shared / words.size >= SIMILAR_SHARE;
  });
}

// A requested cue is only refused when it is word for word the last one.
function isRepeat(draft: CueDraft, earlier: readonly string[], requested: boolean): boolean {
  const last = earlier.at(-1);
  if (last !== undefined && draft.text.toLowerCase() === last.toLowerCase()) return true;
  return !requested && repeatsEarlier(draft.text, earlier);
}

// A request during the wait sees the same transcript the deferred run would, so it replaces it.
function onTrigger(state: CueState, trigger: CueTrigger, context: CueContext): CueStep {
  switch (state.kind) {
    case "idle":
      return startOrWait(trigger, context);
    case "waiting": {
      if (trigger === "them_spoke") return stay(state);
      const step = generate(trigger, context.themVersion);
      return { state: step.state, effects: [{ type: "cancel_wait" }, ...step.effects] };
    }
    case "generating":
      return stay({ kind: "generating_dirty", run: state.run, next: trigger });
    case "generating_dirty":
      return stay({ ...state, next: merge(state.next, trigger) });
  }
}

function onGapEnded(state: CueState, context: CueContext): CueStep {
  return state.kind === "waiting" ? generate("them_spoke", context.themVersion) : stay(state);
}

// A result is stale once the other person said more after its run started. A request is never
// left without an answer: a stale run is redone, and an empty one becomes NOTHING_NEW.
function onFinished(state: CueState, draft: CueDraft | null, context: CueContext): CueStep {
  if (state.kind === "idle" || state.kind === "waiting") return stay(state);
  const dirty = state.kind === "generating_dirty";
  const requested = state.run.trigger === "requested" || (dirty && state.next === "requested");
  if (context.themVersion !== state.run.themVersion) {
    const dropped: CueEffect[] = draft === null ? [] : [{ type: "drop", reason: "stale" }];
    if (!dirty && !requested) return { state: IDLE, effects: dropped };
    const step = startOrWait(requested ? "requested" : "them_spoke", context);
    return { state: step.state, effects: [...dropped, ...step.effects] };
  }
  const repeat = draft !== null && isRepeat(draft, context.earlier, requested);
  const usable = repeat ? null : draft;
  const answer = usable ?? (requested ? NOTHING_NEW : null);
  return {
    state: IDLE,
    effects: [
      ...(repeat ? [{ type: "drop", reason: "repeat" } as const] : []),
      ...(answer === null ? [] : [{ type: "send", draft: answer } as const]),
    ],
  };
}

export function stepCue(state: CueState, event: CueEvent, context: CueContext): CueStep {
  switch (event.type) {
    case "trigger":
      return onTrigger(state, event.trigger, context);
    case "gap_ended":
      return onGapEnded(state, context);
    case "finished":
      return onFinished(state, event.draft, context);
  }
}
