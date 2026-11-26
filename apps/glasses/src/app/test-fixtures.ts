import {
  type ActionPlan,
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

export const INTRO_PLAN: ActionPlan = {
  id: "plan-1",
  kind: "WARM_INTRO",
  title: "Intro Elena to Alex",
  items: [
    {
      id: "opt-in",
      enabled: true,
      action: {
        kind: "TG_OPT_IN",
        to: "alexchen",
        text: "Want an intro to Elena (TonX) re: Even G2 distribution?",
      },
    },
    {
      id: "log",
      enabled: true,
      action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
    },
  ],
};

export function stateOn(screen: Screen, overrides: Partial<AppState> = {}): AppState {
  return {
    nowMs: NOW_MS,
    radar: RADAR,
    screen,
    link: "online",
    notice: null,
    resolvedIntroIds: [],
    dismissedResearch: false,
    ...overrides,
  };
}
