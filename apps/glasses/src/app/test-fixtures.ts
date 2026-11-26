import {
  type ActionPlan,
  type ContactDossier,
  FIXTURE_CONTACTS,
  fixtureRadar,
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

export const FOLLOW_UP_PLAN: ActionPlan = {
  id: "plan-1",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "message",
      enabled: true,
      action: {
        kind: "TG_MESSAGE",
        to: "elena_tonx",
        text: "Great meeting you, Elena. Here is our deck for the Demo Day slot.",
      },
    },
    {
      id: "save",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONTACT", name: "Elena Volkova", note: "send the deck" },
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
    dismissedResearch: false,
    ...overrides,
  };
}
