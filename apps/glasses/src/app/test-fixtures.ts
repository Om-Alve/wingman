import {
  type ActionPlan,
  type ContactDossier,
  type ConversationSummary,
  type Cue,
  FIXTURE_CONTACTS,
  fixtureRadar,
  type RadarSnapshot,
} from "@backchannel/shared";
import type { AppState, Screen, ShownCue } from "./state";

export const NOW_MS = Date.parse("2026-11-25T10:00:00.000Z");
export const RADAR = fixtureRadar(new Date(NOW_MS));
export const NO_MEETING: RadarSnapshot = { ...RADAR, nextUp: null };

export const shown = (
  cue: Cue,
  atMs = NOW_MS,
  extra: Partial<Omit<ShownCue, "cue" | "atMs">> = {},
): ShownCue => ({ cue, atMs, earlier: false, re: null, usedAtMs: null, ...extra });

// Newest first, as the relay sends them: today, yesterday, and five days ago.
export const RECENT: ConversationSummary[] = [
  {
    conversationId: "conv-3",
    personName: "Elena Volkova",
    company: "TonX",
    goal: "get a Demo Day slot",
    outcome: "progress",
    atIso: "2026-11-25T08:30:00.000Z",
  },
  {
    conversationId: "conv-2",
    personName: "Tim Cook",
    company: "Apple",
    goal: "an internship",
    outcome: "achieved",
    atIso: "2026-11-24T16:00:00.000Z",
  },
  {
    conversationId: "conv-1",
    personName: "Satya Nadella",
    company: "Microsoft",
    goal: "",
    outcome: "missed",
    atIso: "2026-11-20T09:00:00.000Z",
  },
];
export const WITH_RECENT: RadarSnapshot = { ...RADAR, recent: RECENT };
export const RECENT_ONLY: RadarSnapshot = { ...NO_MEETING, recent: RECENT };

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
