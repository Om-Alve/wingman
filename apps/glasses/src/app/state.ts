import {
  type ActionPlan,
  type Brief,
  type ContactDossier,
  type ConversationSummary,
  type Cue,
  type Debrief,
  type IfAsked,
  type Outcome,
  type PlanItem,
  type RadarSnapshot,
  type ResearchStatus,
  type ResearchStep,
  type SpeakerRole,
  type StagedBrief,
  tagFrame,
} from "@wingman/shared";
import type { Staging } from "./staging";
export const COUNTDOWN_MS = 5000;
// Prepared answers share a page two at a time: a question line, two answer lines, a blank line.
export const IF_ASKED_PER_PAGE = 2;
export const HOLD_TO_SEND_MS = 2000;
// Ticks run every 250 ms, so a bigger gap means the WebView was suspended.
export const STALE_TICK_MS = 1500;
export const CUE_STALE_MS = 25_000;
// An unread cue stays put this long before a passive cue may replace it, so it can be read.
export const CUE_MIN_DWELL_MS = 1_500;
export const END_CONFIRM_MS = 3000;
export const WRAPPING_TIMEOUT_MS = 45_000;
export const ANALYZING_TIMEOUT_MS = 6000;
export const HEARING_CLEAR_MS = 4000;

export type LinkStatus = "fixture" | "unpaired" | "connecting" | "online" | "offline";

// The resting screen. cursor: the key of the waiting item the wearer scrolled to, null at rest.
export type HomeScreen = { kind: "home"; cursor: string | null };
export const HOME_AT_REST: HomeScreen = { kind: "home", cursor: null };
// Read-only: the wearer's recent conversations, newest first.
export type RecentScreen = { kind: "recent"; cursor: number };
export type BriefScreen = { kind: "brief"; brief: Brief; page: number; returnTo: BaseScreen };
// The preview of its plan returns here, so a cancelled save is not a lost debrief.
export type DebriefScreen = { kind: "debrief"; debrief: Debrief; plan: ActionPlan; page: number };
// A debrief the wearer went back from without saving. Home offers it until it is saved or the
// wearer goes back from a newer one.
export type UnsavedDebrief = Pick<DebriefScreen, "debrief" | "plan">;
export type BaseScreen = HomeScreen | RecentScreen | BriefScreen | DebriefScreen;
export type ResearchEntry = { step: ResearchStep; status: ResearchStatus; detail: string };
// A step reported again replaces its entry and keeps its place.
export function withStep(steps: readonly ResearchEntry[], entry: ResearchEntry): ResearchEntry[] {
  return steps.some((seen) => seen.step === entry.step)
    ? steps.map((seen) => (seen.step === entry.step ? entry : seen))
    : [...steps, entry];
}
export type ResearchingScreen = {
  kind: "researching";
  // In the order each step was first reported.
  steps: ResearchEntry[];
  returnTo: BaseScreen;
};
export type ListeningScreen = {
  kind: "listening";
  phase: "recording" | "thinking";
  transcript: string;
  returnTo: BaseScreen;
};
export type PreviewScreen = {
  kind: "preview";
  plan: ActionPlan;
  cursor: number;
  holdStartedAtMs: number | null;
  returnTo: BaseScreen;
};
export type CountdownScreen = {
  kind: "countdown";
  plan: ActionPlan;
  endsAtMs: number;
  returnTo: BaseScreen;
};
export type LiveView = { kind: "cue" } | { kind: "brief"; page: number };
// earlier: the other person has said more since this cue arrived, so it answers an older line.
// re: their newest line when the cue arrived.
export type ShownCue = {
  cue: Cue;
  atMs: number;
  earlier: boolean;
  re: string | null;
};
// A passive cue that arrived while an unread one was still within CUE_MIN_DWELL_MS. Only the
// newest waits. re: their newest line when it arrived.
export type PendingCue = { cue: Cue; re: string | null };
// The newest turn that ended. It awaits a cue until one arrives, the relay decides the wearer
// said it, or ANALYZING_TIMEOUT_MS passes.
export type EndedTurn = { text: string; endedAtMs: number; awaiting: boolean };
// The words being heard, whoever says them.
export type HeardTail = { text: string; atMs: number };
export type LiveScreen = {
  kind: "live";
  briefId: string | null;
  brief: Brief | null;
  phase: "starting" | "listening" | "ending";
  view: LiveView;
  cue: ShownCue | null;
  pendingCue: PendingCue | null;
  heard: HeardTail | null;
  turn: EndedTurn | null;
  lastThem: string | null;
  // The wearer has finished a turn of their own, so the opener has had its moment.
  wearerSpoke: boolean;
  startedAtMs: number;
  endArmedAtMs: number | null;
  returnTo: BaseScreen;
};
// The conversation is over and its debrief is being written.
export type WrappingScreen = { kind: "wrapping"; sinceMs: number; returnTo: BaseScreen };
export type Screen =
  | BaseScreen
  | ListeningScreen
  | ResearchingScreen
  | PreviewScreen
  | CountdownScreen
  | LiveScreen
  | WrappingScreen;

export type DebriefPage = "summary" | "notes" | "promised" | "playbook";

export type BriefPage =
  | { kind: "who" }
  | { kind: "recent" }
  | { kind: "angle" }
  | { kind: "say" }
  | { kind: "if_asked"; items: IfAsked[] }
  | { kind: "watch" };

export type AppState = {
  nowMs: number;
  radar: RadarSnapshot;
  screen: Screen;
  link: LinkStatus;
  notice: string | null;
  // The wearer cancelled a research run. Progress carries no run id, so the rest of that run,
  // up to its brief or an error, is dropped instead of reopening the researching screen.
  dismissedResearch: boolean;
  // Sentences typed on the phone to research ahead of time. The lens never shows them.
  staging: Staging[];
  unsaved: UnsavedDebrief | null;
};

export type PreviewRow = { kind: "send" } | { kind: "item"; item: PlanItem };

// Something waiting for the wearer that home lists and a tap on its line opens.
export type HomeItem =
  | { kind: "staged"; staged: StagedBrief }
  | { kind: "brief"; person: ContactDossier }
  | { kind: "debrief"; unsaved: UnsavedDebrief }
  | { kind: "recent"; count: number };

export const EMPTY_RADAR: RadarSnapshot = { nextUp: null, recent: [], staged: [] };

// The newest ready briefs. With them, the meeting line and one line for each other item still
// fit the body.
const HOME_STAGED_MAX = 2;

export function initialState(nowMs: number, link: LinkStatus): AppState {
  return {
    nowMs,
    radar: EMPTY_RADAR,
    screen: HOME_AT_REST,
    link,
    notice: null,
    dismissedResearch: false,
    staging: [],
    unsaved: null,
  };
}

export function previewRows(plan: ActionPlan): PreviewRow[] {
  return [{ kind: "send" }, ...plan.items.map((item) => ({ kind: "item" as const, item }))];
}

export function canSend(link: LinkStatus): boolean {
  return link === "online" || link === "fixture";
}

export function micOpen(screen: Screen): boolean {
  switch (screen.kind) {
    case "listening":
      return screen.phase === "recording";
    case "live":
      return screen.phase !== "ending";
    case "home":
    case "recent":
    case "brief":
    case "researching":
    case "preview":
    case "countdown":
    case "wrapping":
    case "debrief":
      return false;
  }
}

// Frames that arrive after the wearer stopped would land after audio_stop or live_stop, so
// only a screen whose mic is open forwards them.
export function shouldForwardAudio(state: AppState): boolean {
  return micOpen(state.screen);
}

// What goes on the wire for one mic frame: nothing once the mic is closed, the Even app's
// speaker role in front of the PCM during a conversation, which live_start announces with
// roleTagged, and the bare PCM for a spoken command.
export function outgoingFrame(
  state: AppState,
  pcm: Uint8Array,
  role: SpeakerRole,
): Uint8Array | null {
  if (!shouldForwardAudio(state)) return null;
  return state.screen.kind === "live" ? tagFrame(role, pcm) : pcm;
}

export function baseOf(screen: Screen): BaseScreen {
  switch (screen.kind) {
    case "home":
    case "recent":
    case "brief":
    case "debrief":
      return screen;
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "live":
    case "wrapping":
      return screen.returnTo;
  }
}

// Pages with nothing to show are left out. The summary always has the recap.
export function debriefPages(debrief: Debrief): DebriefPage[] {
  const notes = debrief.wentWell.length > 0 || debrief.improve.length > 0;
  return [
    "summary",
    ...(notes ? (["notes"] as const) : []),
    ...(debrief.commitments.length > 0 ? (["promised"] as const) : []),
    ...(debrief.lessons.length > 0 ? (["playbook"] as const) : []),
  ];
}

// Who the person is comes first, then what they did lately, which has no page when there is
// nothing to show. The prepared answers sit between what to say and what to watch, so they are
// read just before walking over.
export function briefPages(brief: Brief): BriefPage[] {
  const recent: BriefPage[] =
    brief.hooks.length + brief.history.length > 0 ? [{ kind: "recent" }] : [];
  const items = brief.ifAsked ?? [];
  const ifAsked: BriefPage[] = [];
  for (let start = 0; start < items.length; start += IF_ASKED_PER_PAGE) {
    ifAsked.push({ kind: "if_asked", items: items.slice(start, start + IF_ASKED_PER_PAGE) });
  }
  return [
    { kind: "who" },
    ...recent,
    { kind: "angle" },
    { kind: "say" },
    ...ifAsked,
    { kind: "watch" },
  ];
}

// The page of a newer copy of a brief that shows what `page` showed: prepared answers go in
// before the watch page, so it stays the last page, and every other page keeps its number.
export function samePage(before: Brief, page: number, after: Brief): number {
  const count = briefPages(after).length;
  return briefPages(before)[page]?.kind === "watch" ? count - 1 : clampCursor(page, count);
}

// What home lists is made from.
export type Listed = Pick<AppState, "radar" | "unsaved">;

// In the order home lists them: what is ready to open first, then what can wait.
export function homeItems({ radar, unsaved }: Listed): HomeItem[] {
  const { nextUp, recent, staged } = radar;
  return [
    ...staged
      .slice(0, HOME_STAGED_MAX)
      .map((brief) => ({ kind: "staged", staged: brief }) as const),
    ...(nextUp === null ? [] : [{ kind: "brief", person: nextUp.dossier } as const]),
    ...(unsaved === null ? [] : [{ kind: "debrief", unsaved } as const]),
    ...(recent.length === 0 ? [] : [{ kind: "recent", count: recent.length } as const]),
  ];
}

// What the cursor holds, so it stays on the item the wearer chose when the list changes around
// it, and never lands on another.
export function homeItemKey(item: HomeItem): string {
  switch (item.kind) {
    case "staged":
      return `staged:${item.staged.briefId}`;
    case "brief":
      return `brief:${item.person.id}`;
    case "debrief":
      return `debrief:${item.unsaved.plan.id}`;
    case "recent":
      return "recent";
  }
}

// The item under the cursor. None at rest, and none once the item has left the list.
export function homeItemAt(listed: Listed, cursor: string | null): HomeItem | undefined {
  return homeItems(listed).find((item) => homeItemKey(item) === cursor);
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

export function homeItemLabel(item: HomeItem): string {
  switch (item.kind) {
    case "staged":
      return `Ready: ${item.staged.name}`;
    case "brief":
      return `Brief ${firstName(item.person.name)}`;
    case "debrief":
      return "Unsaved debrief";
    case "recent":
      return `Recent talks (${item.count})`;
  }
}

// What the Brief item says for the wearer, as if spoken.
export function prepareUtterance({ name, company }: ContactDossier): string {
  const who = company.trim() === "" ? name : `${name} from ${company}`;
  return `${who}, prepare me for our meeting`;
}

const OUTCOME_LABELS: Record<Outcome, string> = {
  achieved: "Got it",
  progress: "Progress",
  missed: "Missed",
  unclear: "Unclear",
};

export function talkLabel({ personName, outcome }: ConversationSummary): string {
  return `${firstName(personName)} - ${OUTCOME_LABELS[outcome]}`;
}

const DAY_MS = 24 * 60 * 60_000;
const MONTH_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

// Days are UTC days, like the calendar times on the preview.
export function relativeDay(atIso: string, nowMs: number): string {
  const day = (ms: number) => Math.floor(ms / DAY_MS);
  const at = Date.parse(atIso);
  const daysAgo = day(nowMs) - day(at);
  if (daysAgo === 0) return "today";
  if (daysAgo === 1) return "yesterday";
  return MONTH_DAY.format(at);
}

export function clampCursor(cursor: number, length: number): number {
  return Math.max(0, Math.min(cursor, length - 1));
}
