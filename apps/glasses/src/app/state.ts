import type { ContactDossier, RadarSnapshot } from "@backchannel/shared";
import { BODY_LINES } from "./text";

export type RadarScreen = { kind: "radar"; cursor: number };
export type IntrosScreen = { kind: "intros"; cursor: number };
export type DossierScreen = { kind: "dossier"; dossier: ContactDossier; page: number };
export type BaseScreen = RadarScreen | IntrosScreen | DossierScreen;
export type ListeningScreen = {
  kind: "listening";
  phase: "recording" | "thinking";
  transcript: string;
  returnTo: BaseScreen;
};
export type Screen = BaseScreen | ListeningScreen;

export type AppState = {
  nowMs: number;
  radar: RadarSnapshot;
  screen: Screen;
  notice: string | null;
};

export type RadarItem =
  | { kind: "open"; dossier: ContactDossier }
  | { kind: "speak" }
  | { kind: "intros"; count: number };

export const EMPTY_RADAR: RadarSnapshot = { nextUp: null, pendingIntros: [], connectedToday: 0 };

export function initialState(nowMs: number): AppState {
  return { nowMs, radar: EMPTY_RADAR, screen: { kind: "radar", cursor: 0 }, notice: null };
}

export function radarMenu(radar: RadarSnapshot): RadarItem[] {
  const open: RadarItem[] = radar.nextUp ? [{ kind: "open", dossier: radar.nextUp.dossier }] : [];
  return [...open, { kind: "speak" }, { kind: "intros", count: radar.pendingIntros.length }];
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
