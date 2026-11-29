import type { Brief, Cue, Debrief } from "./coach";
import type { ContactDossier } from "./contact";
import type { RadarSnapshot } from "./radar";

const ELENA: ContactDossier = {
  id: "elena-volkova",
  name: "Elena Volkova",
  company: "TonX",
  role: "Head of Ecosystem",
  note: "Prefers a short email first",
  lastTouchpoint: 'TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
  mutuals: ["alexchen", "maya"],
  hooks: ["Open ask: Demo Day slot"],
  touchpoints: [
    'TG Oct 18: "Loved the G2 demo video"',
    'Notion Sep 30: "Met at TOKEN2049 Singapore"',
  ],
  sources: ["notion"],
};

const ALEX: ContactDossier = {
  id: "alex-chen",
  name: "Alex Chen",
  company: "Sequoia",
  role: "Partner",
  lastTouchpoint: 'TG Oct 12: "send traction"',
  mutuals: ["maya"],
  hooks: ["Wants G2 traction numbers", "Leads seed rounds in AI wearables"],
  touchpoints: ['Gmail Sep 28: "Re: Backchannel deck"', 'TG Sep 3: "Ping me after Demo Day"'],
  sources: ["gmail"],
};

export const FIXTURE_CONTACTS: readonly ContactDossier[] = [ELENA, ALEX];

const MINUTE_MS = 60_000;

export function fixtureRadar(now: Date): RadarSnapshot {
  const at = (minutes: number) => new Date(now.getTime() + minutes * MINUTE_MS).toISOString();
  return {
    nextUp: { startsAtIso: at(8), dossier: ALEX },
    recent: [],
    staged: [],
  };
}

export const FIXTURE_BRIEF: Brief = {
  id: "brief-elena-volkova",
  person: {
    name: "Elena Volkova",
    company: "TonX",
    role: "Head of Ecosystem",
    headline: "Runs ecosystem and Demo Day selection at TonX, the TON accelerator",
    companyLine: "TonX funds and mentors early teams building on TON",
  },
  goal: "get a Demo Day slot",
  hooks: [
    {
      text: "Posted that TonX Demo Day wants hardware teams with real users",
      source: "LinkedIn, Nov 18",
    },
    {
      text: "Said on a panel that wearables are the next app surface",
      source: "TOKEN2049 talk, Sep 19",
    },
    {
      text: "Asked founders to send traction before pitching, not after",
      source: "X, Nov 21",
    },
  ],
  beliefs: [
    "Believes real users matter more than a polished deck",
    "Bets the next crypto apps will be worn, not held",
  ],
  history: ['TG Nov 2: "Let\'s sync in Dubai on G2 apps"', 'TG Oct 18: "Loved the G2 demo video"'],
  angle: [
    "You shipped a mobile app with 1,200 weekly users, the kind of traction she asks for",
    "Your G2 plugin is a wearable app, the surface she called next",
  ],
  opener: "Elena, you said wearables are the next app surface. I built one on G2.",
  ask: "Can we get a five-minute slot at TonX Demo Day in December?",
  avoid: ["Do not lead with the token idea; she dislikes token-first pitches"],
  lessons: ["Led with the demo, not the deck. The partner asked a follow-up."],
  sources: [
    { title: "Elena Volkova on LinkedIn", url: "https://www.linkedin.com/in/elena-volkova-tonx" },
    { title: "TonX Demo Day call for teams", url: "https://tonx.example/demo-day" },
    {
      title: "TOKEN2049 panel: wearables and TON",
      url: "https://token2049.example/talks/wearables",
    },
  ],
  coverage: "rich",
  createdAt: "2026-11-26T09:30:00.000Z",
  ifAsked: [],
};

export const FIXTURE_CUES: readonly [Cue, Cue, Cue] = [
  { id: "cue-1", kind: "say", text: "Mention the 1,200 weekly app users." },
  { id: "cue-2", kind: "ask", text: "Ask what she looks for in a Demo Day hardware team." },
  { id: "cue-3", kind: "steer", text: "Bring it back to the December Demo Day slot." },
];

export const FIXTURE_DEBRIEF: Debrief = {
  conversationId: "conv-elena-volkova",
  outcome: "progress",
  recap: "Elena liked the G2 demo and wants traction numbers before offering a Demo Day slot.",
  wentWell: ["Opened with her own quote about wearables", "Showed the demo on the glasses"],
  improve: ["Had no weekly retention number ready", "Made the ask before she asked about users"],
  commitments: [
    { owner: "me", text: "Send weekly users and retention by Friday" },
    { owner: "them", text: "Share the Demo Day application form" },
  ],
  nextStep: "Email Elena the traction numbers by Friday.",
  lessons: [
    "Bring retention numbers, not only user counts, to accelerator leads.",
    "Wait for the first question about users before making the ask.",
  ],
};
