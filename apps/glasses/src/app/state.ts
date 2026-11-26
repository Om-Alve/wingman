import type {
  ActionPlan,
  Brief,
  ContactDossier,
  Cue,
  Debrief,
  PlanItem,
  RadarSnapshot,
  ResearchStatus,
  ResearchStep,
  Speaker,
} from "@backchannel/shared";
import { BODY_LINES } from "./text";

export const COUNTDOWN_MS = 5000;
export const BRIEF_PAGES = 4;
export const HOLD_TO_SEND_MS = 2000;
// Ticks run every 250 ms, so a bigger gap means the WebView was suspended.
export const STALE_TICK_MS = 1500;
export const CUE_STALE_MS = 25_000;
export const CUE_REQUEST_TIMEOUT_MS = 8000;
export const END_CONFIRM_MS = 3000;
export const WRAPPING_TIMEOUT_MS = 45_000;

export type LinkStatus = "fixture" | "unpaired" | "connecting" | "online" | "offline";

export type RadarScreen = { kind: "radar"; cursor: number };
export type IntrosScreen = { kind: "intros"; cursor: number };
export type DossierScreen = { kind: "dossier"; dossier: ContactDossier; page: number };
export type BriefScreen = { kind: "brief"; brief: Brief; page: number; returnTo: BaseScreen };
// The preview of its plan returns here, so a cancelled save is not a lost debrief.
export type DebriefScreen = {
  kind: "debrief";
  debrief: Debrief;
  plan: ActionPlan;
  page: number;
  discardArmedAtMs: number | null;
};
export type BaseScreen = RadarScreen | IntrosScreen | DossierScreen | BriefScreen | DebriefScreen;
export type ResearchEntry = { step: ResearchStep; status: ResearchStatus; detail: string };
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
// The phone camera is open. Only this screen accepts a scan result.
export type ScanningScreen = { kind: "scanning"; returnTo: RadarScreen };
export type LiveView = { kind: "cue" } | { kind: "brief"; page: number };
export type LiveScreen = {
  kind: "live";
  briefId: string | null;
  brief: Brief | null;
  phase: "starting" | "listening" | "ending";
  view: LiveView;
  cue: Cue | null;
  cueAtMs: number | null;
  cueRequestedAtMs: number | null;
  heard: { speaker: Speaker; text: string } | null;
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
  | ScanningScreen
  | LiveScreen
  | WrappingScreen;

export type DebriefPage = "summary" | "promised" | "playbook";

export type AppState = {
  nowMs: number;
  radar: RadarSnapshot;
  screen: Screen;
  link: LinkStatus;
  notice: string | null;
  // Intros already seen CONNECTED or DECLINED, so a repeated update is a no-op.
  resolvedIntroIds: readonly string[];
  // The wearer cancelled a research run. Progress carries no run id, so the rest of that run,
  // up to its brief or an error, is dropped instead of reopening the researching screen.
  dismissedResearch: boolean;
};

export type PreviewRow = { kind: "send" } | { kind: "item"; item: PlanItem };

export type RadarItem =
  | { kind: "open"; dossier: ContactDossier }
  | { kind: "speak" }
  | { kind: "scan" }
  | { kind: "intros"; count: number };

export const EMPTY_RADAR: RadarSnapshot = {
  nextUp: null,
  pendingIntros: [],
  connectedToday: 0,
  recent: [],
};

export function initialState(nowMs: number, link: LinkStatus): AppState {
  return {
    nowMs,
    radar: EMPTY_RADAR,
    screen: { kind: "radar", cursor: 0 },
    link,
    notice: null,
    resolvedIntroIds: [],
    dismissedResearch: false,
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
    case "radar":
    case "intros":
    case "dossier":
    case "brief":
    case "researching":
    case "preview":
    case "countdown":
    case "scanning":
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

export function baseOf(screen: Screen): BaseScreen {
  switch (screen.kind) {
    case "radar":
    case "intros":
    case "dossier":
    case "brief":
    case "debrief":
      return screen;
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "scanning":
    case "live":
    case "wrapping":
      return screen.returnTo;
  }
}

// Pages with nothing to show are left out. The summary always has the recap.
export function debriefPages(debrief: Debrief): DebriefPage[] {
  const extras = debrief.wentWell.length > 1 || debrief.improve.length > 1;
  return [
    "summary",
    ...(debrief.commitments.length > 0 ? (["promised"] as const) : []),
    ...(debrief.lessons.length > 0 || extras ? (["playbook"] as const) : []),
  ];
}

export function radarMenu(radar: RadarSnapshot): RadarItem[] {
  const open: RadarItem[] = radar.nextUp ? [{ kind: "open", dossier: radar.nextUp.dossier }] : [];
  return [
    ...open,
    { kind: "speak" },
    { kind: "scan" },
    { kind: "intros", count: radar.pendingIntros.length },
  ];
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

export function radarItemLabel(item: RadarItem): string {
  switch (item.kind) {
    case "open":
      return `Open ${firstName(item.dossier.name)} dossier`;
    case "speak":
      return "Speak";
    case "scan":
      return "Scan badge";
    case "intros":
      return `Pending intros (${item.count})`;
  }
}

export function clampCursor(cursor: number, length: number): number {
  return Math.max(0, Math.min(cursor, length - 1));
}

// The first dossier page is the summary; each later page lists one body's worth of touchpoints.
export function dossierPageCount(dossier: ContactDossier): number {
  return 1 + Math.ceil(dossier.touchpoints.length / BODY_LINES);
}
