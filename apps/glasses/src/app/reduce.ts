import { enabledItemIds, type ServerMessage, STAGE_TEXT_MAX } from "@wingman/shared";
import type { InputType } from "../input/input";
import { cueStale, dwelling, hearing, turnAwaiting } from "./coach";
import { onInput } from "./gestures";
import { onServer } from "./server";
import { addStaging, loseInFlight } from "./staging";
import {
  type AppState,
  type CountdownScreen,
  canSend,
  END_CONFIRM_MS,
  type LinkStatus,
  type LiveScreen,
  micOpen,
  WRAPPING_TIMEOUT_MS,
  type WrappingScreen,
} from "./state";
import {
  backHome,
  backToPreview,
  type Effect,
  END_ARMED_NOTICE,
  goTo,
  leaveLive,
  leaveTo,
  NEW_CUE_NOTICE,
  olderThan,
  PAUSED_NOTICE,
  paused,
  type Step,
  shownNow,
  stay,
  withNotice,
} from "./step";

export type { Effect, Step } from "./step";

export type AppEvent =
  | { type: "input"; input: InputType; atMs: number }
  | { type: "server"; message: ServerMessage }
  | { type: "tick"; nowMs: number }
  | { type: "link"; status: LinkStatus }
  | { type: "mic_failed" }
  // A sentence typed on the phone. The phone picks the stageId.
  | { type: "stage"; stageId: string; text: string };

// The only place an execute message is built: a countdown that ran out without input.
function tickCountdown(state: AppState, ticked: AppState, screen: CountdownScreen): Step {
  if (paused(state, ticked.nowMs)) return backToPreview(ticked, screen, PAUSED_NOTICE);
  if (ticked.nowMs < screen.endsAtMs) return stay(ticked);
  return goTo(withNotice(ticked, "Sending..."), screen.returnTo, [
    {
      type: "send",
      message: { type: "execute", planId: screen.plan.id, itemIds: enabledItemIds(screen.plan) },
    },
  ]);
}

// Clears what the clock has ended, so the state matches what coachState derives from it, and
// shows a waiting cue once the one before it has been on the lens long enough to read.
function tickLive(state: AppState, screen: LiveScreen): Step {
  const { nowMs } = state;
  const { cue, turn, heard, pendingCue } = screen;
  const cleared = cue !== null && cueStale(cue, nowMs);
  const promoted = pendingCue !== null && (cue === null || !dwelling(cue, nowMs));
  const expired = olderThan(screen.endArmedAtMs, nowMs, END_CONFIRM_MS);
  const settled = turn?.awaiting === true && !turnAwaiting(turn, nowMs);
  const quiet = heard !== null && hearing(heard, nowMs) === null;
  if (!cleared && !promoted && !expired && !settled && !quiet) return stay(state);
  const notice =
    promoted && screen.view.kind === "brief"
      ? NEW_CUE_NOTICE
      : expired && state.notice === END_ARMED_NOTICE
        ? null
        : state.notice;
  return goTo(
    { ...state, notice },
    {
      ...screen,
      ...(cleared ? { cue: null } : {}),
      ...(promoted ? { cue: shownNow(pendingCue, nowMs, screen.lastThem), pendingCue: null } : {}),
      ...(expired ? { endArmedAtMs: null } : {}),
      ...(settled ? { turn: { ...turn, awaiting: false } } : {}),
      ...(quiet ? { heard: null } : {}),
    },
  );
}

const tickWrapping = (state: AppState, screen: WrappingScreen): Step =>
  olderThan(screen.sinceMs, state.nowMs, WRAPPING_TIMEOUT_MS)
    ? backHome(withNotice(state, "No debrief"))
    : stay(state);

function onTick(state: AppState, nowMs: number): Step {
  const ticked = { ...state, nowMs };
  const { screen } = ticked;
  switch (screen.kind) {
    case "countdown":
      return tickCountdown(state, ticked, screen);
    case "live":
      return tickLive(ticked, screen);
    case "wrapping":
      return tickWrapping(ticked, screen);
    case "home":
    case "recent":
    case "brief":
    case "listening":
    case "researching":
    case "preview":
    case "debrief":
      return stay(ticked);
  }
}

// A conversation outlives a dropped link. Starting it again with the same brief lets the
// relay resume it.
function resumeLive(state: AppState, link: LinkStatus): Effect[] {
  const { screen } = state;
  return link === "online" && state.link !== "online" && screen.kind === "live" && micOpen(screen)
    ? [{ type: "send", message: { type: "live_start", briefId: screen.briefId, roleTagged: true } }]
    : [];
}

// Nothing may be sent once the link is gone, so a running countdown ends here, and a
// listening screen that can never get an answer closes.
function onLink(state: AppState, link: LinkStatus): Step {
  if (link !== "offline" && link !== "unpaired") {
    return stay({ ...state, link }, resumeLive(state, link));
  }
  // A run on a dropped connection never sends the rest of its messages.
  const linked = {
    ...state,
    link,
    dismissedResearch: false,
    staging: loseInFlight(state.staging),
  };
  const { screen } = linked;
  if (screen.kind === "countdown") return backToPreview(linked, screen, "Cancelled");
  if (link === "unpaired" && screen.kind === "listening") return leaveTo(linked, screen.returnTo);
  if (link === "unpaired" && screen.kind === "live") return leaveLive(linked, screen.returnTo);
  return stay(linked);
}

// The mic never opened, so there is nothing to close. A failure that lands after the wearer
// already stopped is left to the relay's answer to audio_stop. A conversation keeps its screen,
// so the wearer can still read the brief and end it.
function onMicFailed(state: AppState): Step {
  const { screen } = state;
  if (screen.kind === "live" && micOpen(screen)) return stay(withNotice(state, "Mic unavailable"));
  return screen.kind === "listening" && screen.phase === "recording"
    ? goTo(withNotice(state, "Mic unavailable"), screen.returnTo)
    : stay(state);
}

// Staging never changes the lens. Offline, the sentence is listed as failed so the phone says why.
function onStage(state: AppState, stageId: string, typed: string): Step {
  const text = typed.trim().slice(0, STAGE_TEXT_MAX);
  if (text === "") return stay(state);
  if (!canSend(state.link)) {
    const status = { kind: "failed", message: "Relay offline" } as const;
    return stay({ ...state, staging: addStaging(state.staging, { stageId, text, status }) });
  }
  return stay(
    { ...state, staging: addStaging(state.staging, { stageId, text, status: { kind: "sent" } }) },
    [{ type: "send", message: { type: "stage_brief", stageId, text } }],
  );
}

export function reduce(state: AppState, event: AppEvent): Step {
  switch (event.type) {
    case "input":
      return onInput(state, event.input, event.atMs);
    case "server":
      return onServer(state, event.message);
    case "tick":
      return onTick(state, event.nowMs);
    case "link":
      return onLink(state, event.status);
    case "mic_failed":
      return onMicFailed(state);
    case "stage":
      return onStage(state, event.stageId, event.text);
  }
}
