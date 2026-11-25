import type { ContactDossier } from "./contact";
import type { RadarSnapshot } from "./radar";

const ELENA: ContactDossier = {
  id: "elena-volkova",
  name: "Elena Volkova",
  company: "TonX",
  role: "Head of Ecosystem",
  telegramHandle: "elena_tonx",
  note: "Prefers Telegram over email",
  lastTouchpoint: 'TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
  mutuals: ["alexchen", "maya"],
  hooks: ["Open ask: Demo Day slot"],
  touchpoints: [
    'TG Oct 18: "Loved the G2 demo video"',
    'Notion Sep 30: "Met at TOKEN2049 Singapore"',
  ],
  sources: ["telegram", "notion"],
};

const ALEX: ContactDossier = {
  id: "alex-chen",
  name: "Alex Chen",
  company: "Sequoia",
  role: "Partner",
  telegramHandle: "alexchen",
  lastTouchpoint: 'TG Oct 12: "send traction"',
  mutuals: ["maya"],
  hooks: ["Wants G2 traction numbers", "Leads seed rounds in AI wearables"],
  touchpoints: ['Gmail Sep 28: "Re: Backchannel deck"', 'TG Sep 3: "Ping me after Demo Day"'],
  sources: ["telegram", "gmail"],
};

export const FIXTURE_CONTACTS: readonly ContactDossier[] = [ELENA, ALEX];

const MINUTE_MS = 60_000;

export function fixtureRadar(now: Date): RadarSnapshot {
  const at = (minutes: number) => new Date(now.getTime() + minutes * MINUTE_MS).toISOString();
  return {
    nextUp: { startsAtIso: at(8), dossier: ALEX },
    pendingIntros: [
      {
        id: "intro-elena-alex",
        personAName: "Elena Volkova",
        personBName: "Alex Chen",
        context: "G2 distribution",
        status: "PENDING_OPT_IN",
        updatedAt: at(-45),
      },
      {
        id: "intro-maya-elena",
        personAName: "Maya Patel",
        personBName: "Elena Volkova",
        context: "Demo Day slot",
        status: "PENDING_OPT_IN",
        updatedAt: at(-120),
      },
    ],
    connectedToday: 5,
  };
}
