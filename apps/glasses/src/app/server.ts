import {
  type ActionPlan,
  type Brief,
  type Debrief,
  type ErrorCode,
  echoes,
  type ServerMessage,
} from "@wingman/shared";
import { dwelling } from "./coach";
import { onStageMessage } from "./staging";
import {
  type AppState,
  type BaseScreen,
  baseOf,
  clampCursor,
  type DebriefScreen,
  HOME_AT_REST,
  homeItemAt,
  type Listed,
  type LiveScreen,
  type PendingCue,
  type ResearchEntry,
  type Screen,
  samePage,
  withStep,
} from "./state";
import {
  backHome,
  goTo,
  leaveLive,
  leaveTo,
  NEW_CUE_NOTICE,
  type Step,
  shownNow,
  stay,
  withNotice,
} from "./step";

// What waits at home follows the radar and the unsaved debrief, and the recent list the radar.
// When either changes, a home cursor whose item is gone goes back to rest, so it never lands on
// an item the wearer did not choose, and the recent cursor is clamped.
function clampBase(screen: BaseScreen, listed: Listed): BaseScreen {
  switch (screen.kind) {
    case "home":
      return homeItemAt(listed, screen.cursor) === undefined ? HOME_AT_REST : screen;
    case "recent":
      return { ...screen, cursor: clampCursor(screen.cursor, listed.radar.recent.length) };
    case "debrief":
      return screen;
    case "brief":
      return { ...screen, returnTo: clampBase(screen.returnTo, listed) };
  }
}

function clampScreen(screen: Screen, listed: Listed): Screen {
  switch (screen.kind) {
    case "home":
    case "recent":
    case "brief":
    case "debrief":
      return clampBase(screen, listed);
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "live":
    case "wrapping":
      return { ...screen, returnTo: clampBase(screen.returnTo, listed) };
  }
}

const clamped = (state: AppState): AppState => ({
  ...state,
  screen: clampScreen(state.screen, state),
});

type ExecuteResult = Extract<ServerMessage, { type: "executed" }>["results"][number];

function resultNotice(results: ExecuteResult[]): string {
  const failed = results.find((result) => !result.ok);
  return failed === undefined
    ? `Sent ${results.length}/${results.length}`
    : `Failed: ${failed.detail ?? failed.itemId}`;
}

function onResearchProgress(state: AppState, entry: ResearchEntry): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay(state);
  switch (screen.kind) {
    case "researching":
      return goTo(state, { ...screen, steps: withStep(screen.steps, entry) });
    case "listening":
    case "home":
    case "recent":
    case "brief":
      return leaveTo(state, { kind: "researching", steps: [entry], returnTo: baseOf(screen) });
    case "preview":
    case "countdown":
    case "live":
    case "wrapping":
    case "debrief":
      return stay(state);
  }
}

function holdsBrief(screen: BaseScreen, briefId: string): boolean {
  return (
    screen.kind === "brief" && (screen.brief.id === briefId || holdsBrief(screen.returnTo, briefId))
  );
}

// The relay sends a brief again, with the same id, once its prepared answers are written.
function refreshBase(screen: BaseScreen, brief: Brief): BaseScreen {
  if (screen.kind !== "brief") return screen;
  const returnTo = refreshBase(screen.returnTo, brief);
  return screen.brief.id === brief.id
    ? { ...screen, brief, page: samePage(screen.brief, screen.page, brief), returnTo }
    : { ...screen, returnTo };
}

function refreshLive(screen: LiveScreen, brief: Brief): LiveScreen {
  const returnTo = refreshBase(screen.returnTo, brief);
  if (screen.brief === null || screen.brief.id !== brief.id) return { ...screen, returnTo };
  const { view } = screen;
  return {
    ...screen,
    brief,
    view:
      view.kind === "brief"
        ? { kind: "brief", page: samePage(screen.brief, view.page, brief) }
        : view,
    returnTo,
  };
}

function refreshScreen(screen: Screen, brief: Brief): Screen {
  switch (screen.kind) {
    case "home":
    case "recent":
    case "brief":
    case "debrief":
      return refreshBase(screen, brief);
    case "live":
      return refreshLive(screen, brief);
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "wrapping":
      return { ...screen, returnTo: refreshBase(screen.returnTo, brief) };
  }
}

// Only a wearer still waiting for an answer gets a new brief, so one that lands after a cancel
// does not take over the lens. Until research starts, the brief the wearer spoke from may still
// get its prepared answers, and those update it where it is instead.
function onBrief(state: AppState, brief: Brief): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay({ ...state, dismissedResearch: false });
  const waiting =
    screen.kind === "researching" ||
    (screen.kind === "listening" &&
      screen.phase === "thinking" &&
      !holdsBrief(screen.returnTo, brief.id));
  return waiting
    ? goTo(state, { kind: "brief", brief, page: 0, returnTo: baseOf(screen) })
    : goTo(state, refreshScreen(screen, brief));
}

type LiveMessage = Extract<ServerMessage, { type: "live_state" | "heard" | "cue" | "no_cue" }>;
type HeardMessage = Extract<ServerMessage, { type: "heard" }>;

// The relay sends every word as unknown while it is spoken and when its turn ends, and names
// the speaker of the finished turn only afterwards. So the bar follows the unknown words and
// interim ones, and a decided line, which can land while a newer turn is being spoken, leaves it.
function onHeard(screen: LiveScreen, message: HeardMessage, nowMs: number): LiveScreen {
  const { speaker, text, final } = message;
  if (!final) return { ...screen, heard: { text, atMs: nowMs } };
  switch (speaker) {
    case "unknown":
      return {
        ...screen,
        heard: { text, atMs: nowMs },
        turn: { text, endedAtMs: nowMs, awaiting: true },
      };
    // Their turn still awaits its cue. A cue shown before it now answers an older line.
    case "them": {
      const { cue, turn } = screen;
      return {
        ...screen,
        turn: turn?.text === text ? turn : { text, endedAtMs: nowMs, awaiting: true },
        lastThem: text,
        cue: cue === null || cue.re === text ? cue : { ...cue, earlier: true },
      };
    }
    // The wearer has moved on, so a cue still waiting for its turn on the lens is dropped, and a
    // cue they just said is done with and leaves the lens.
    case "me": {
      const { cue, turn } = screen;
      const said = cue !== null && echoes(text, [cue.cue.text]);
      return {
        ...screen,
        turn: turn?.text === text ? { ...turn, awaiting: false } : turn,
        cue: said ? null : cue,
        pendingCue: null,
        wearerSpoke: true,
      };
    }
  }
}

// A session the relay refuses or has lost cannot continue, so it ends without a live_stop.
const ENDS_LIVE: ReadonlySet<ErrorCode> = new Set(["unauthorized", "not_found", "limit_reached"]);

function onLiveMessage(state: AppState, message: LiveMessage): Step {
  const { screen } = state;
  if (screen.kind !== "live") return stay(state);
  switch (message.type) {
    case "live_state":
      if (message.state === "ended") {
        return leaveLive(state, {
          kind: "wrapping",
          sinceMs: state.nowMs,
          returnTo: screen.returnTo,
        });
      }
      return screen.phase === "starting"
        ? goTo(state, { ...screen, phase: "listening" })
        : stay(state);
    case "heard":
      return goTo(state, onHeard(screen, message, state.nowMs));
    // A cue answers the turn that awaited it. A different cue waits while the one on the lens is
    // still being read, unless it is a recovery.
    case "cue": {
      const { turn, cue } = screen;
      const incoming: PendingCue = { cue: message.cue, re: screen.lastThem };
      const answered: LiveScreen = {
        ...screen,
        turn: turn === null ? null : { ...turn, awaiting: false },
      };
      const waits =
        message.cue.risk !== true &&
        cue !== null &&
        cue.cue.id !== message.cue.id &&
        dwelling(cue, state.nowMs);
      if (waits) return goTo(state, { ...answered, pendingCue: incoming });
      const cued: LiveScreen = {
        ...answered,
        cue: shownNow(incoming, state.nowMs, screen.lastThem),
        pendingCue: null,
      };
      return screen.view.kind === "brief"
        ? goTo(withNotice(state, NEW_CUE_NOTICE), cued)
        : goTo(state, cued);
    }
    // Nothing is coming for the turn, so the lens stops analyzing at once and keeps any
    // suggestion it shows. A cue still waiting answers an older line, so it is dropped.
    case "no_cue": {
      const { turn } = screen;
      return goTo(state, {
        ...screen,
        pendingCue: null,
        turn: turn === null ? null : { ...turn, awaiting: false },
      });
    }
  }
}

function onError(state: AppState, code: ErrorCode, notice: string): Step {
  const noticed = { ...withNotice(state, notice), dismissedResearch: false };
  const { screen } = state;
  switch (screen.kind) {
    case "listening":
    case "researching":
      return leaveTo(noticed, screen.returnTo);
    case "live":
      return ENDS_LIVE.has(code) ? leaveLive(noticed, screen.returnTo) : stay(noticed);
    // The relay could not write the debrief, so there is nothing left to wait for.
    case "wrapping":
      return backHome(noticed);
    case "home":
    case "recent":
    case "brief":
    case "preview":
    case "countdown":
    case "debrief":
      return stay(noticed);
  }
}

// Only a wearer waiting for this conversation's debrief gets it.
function onDebrief(state: AppState, debrief: Debrief, plan: ActionPlan): Step {
  const { screen } = state;
  const next: DebriefScreen = { kind: "debrief", debrief, plan, page: 0 };
  if (screen.kind === "wrapping") return goTo(state, next);
  if (screen.kind === "live" && screen.phase === "ending") return leaveLive(state, next);
  return stay(state);
}

// A saved debrief is done with: home stops offering it, and a wearer still on it lands back home.
function onExecuted(state: AppState, planId: string, results: ExecuteResult[]): Step {
  const { screen, unsaved } = state;
  const open = screen.kind === "debrief" && screen.plan.id === planId;
  const kept = unsaved?.plan.id === planId;
  if (!(open || kept) || !results.every((result) => result.ok)) {
    return stay(withNotice(state, resultNotice(results)));
  }
  const saved = withNotice(
    clamped({ ...state, unsaved: kept ? null : unsaved }),
    `Saved ${results.length}/${results.length}`,
  );
  return open ? backHome(saved) : stay(saved);
}

export function onServer(state: AppState, message: ServerMessage): Step {
  switch (message.type) {
    case "snapshot":
      return stay(clamped({ ...state, radar: message.radar }));
    case "transcript":
      return state.screen.kind === "listening"
        ? goTo(state, { ...state.screen, transcript: message.text })
        : stay(state);
    case "error":
      return onError(state, message.code, message.message);
    case "executed":
      return onExecuted(state, message.planId, message.results);
    case "research_progress":
      return onResearchProgress(state, {
        step: message.step,
        status: message.status,
        detail: message.detail,
      });
    case "brief":
      return onBrief(state, message.brief);
    case "live_state":
    case "heard":
    case "cue":
    case "no_cue":
      return onLiveMessage(state, message);
    case "debrief":
      return onDebrief(state, message.debrief, message.plan);
    case "stage_progress":
    case "brief_staged":
    case "stage_failed":
      return stay({ ...state, staging: onStageMessage(state.staging, message) });
  }
}
