import {
  type ContactDossier,
  FIXTURE_CONTACTS,
  fixtureRadar,
  type IntroSummary,
  type RadarSnapshot,
} from "@backchannel/shared";
import type { AppState, Screen } from "./state";

export const NOW_MS = Date.parse("2026-11-25T10:00:00.000Z");
export const RADAR = fixtureRadar(new Date(NOW_MS));
export const NO_MEETING: RadarSnapshot = { ...RADAR, nextUp: null };

function fixtureContact(id: string): ContactDossier {
  const found = FIXTURE_CONTACTS.find((contact) => contact.id === id);
  if (found === undefined) throw new Error(`no fixture contact ${id}`);
  return found;
}

export const ELENA = fixtureContact("elena-volkova");
export const ALEX = fixtureContact("alex-chen");

function fixtureIntro(index: number): IntroSummary {
  const intro = RADAR.pendingIntros[index];
  if (intro === undefined) throw new Error(`no fixture intro ${index}`);
  return intro;
}

export const ELENA_ALEX = fixtureIntro(0);
export const MAYA_ELENA = fixtureIntro(1);

export function stateOn(screen: Screen, overrides: Partial<AppState> = {}): AppState {
  return { nowMs: NOW_MS, radar: RADAR, screen, notice: null, ...overrides };
}
