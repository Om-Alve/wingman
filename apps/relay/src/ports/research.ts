import type { ResearchStep } from "@backchannel/shared";

export type Finding = {
  title: string;
  url: string;
  text: string;
  publishedAt?: string;
  label: string;
};

export type WearerProfile = { name: string; summary: string };

export type PersonFinding = { headline: string; finding: Finding };

export type PersonQuery = { name: string; company: string };

export interface ProfilePort {
  wearerProfile(uid: string): Promise<WearerProfile | null>;
  // Newest lesson first.
  playbook(uid: string): Promise<string[]>;
  // Called after lessons are written, so the next brief reads them.
  invalidatePlaybook(): void;
}

export interface ResearchPort {
  person(input: PersonQuery): Promise<PersonFinding | null>;
  posts(input: PersonQuery & { sinceIso: string }): Promise<Finding[]>;
  web(input: PersonQuery & { goal: string }): Promise<Finding[]>;
}

export interface SocialPort {
  recentPosts(input: PersonQuery): Promise<Finding[]>;
}

export type SourceStep = Exclude<ResearchStep, "writing">;

export type ResearchScript = {
  fail: readonly SourceStep[];
  hang: readonly SourceStep[];
  delayMs: number;
};

export type ResearchScriptControl = {
  current(): ResearchScript;
  set(script: Partial<ResearchScript>): void;
};

const UNSCRIPTED: ResearchScript = { fail: [], hang: [], delayMs: 0 };

export function createResearchScript(): ResearchScriptControl {
  let script = UNSCRIPTED;
  return {
    current: () => script,
    set(next) {
      script = { ...UNSCRIPTED, ...next };
    },
  };
}

async function scripted<T>(
  control: ResearchScriptControl,
  step: SourceStep,
  answer: () => T,
): Promise<T> {
  const { fail, hang, delayMs } = control.current();
  if (hang.includes(step)) return new Promise<T>(() => undefined);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  if (fail.includes(step)) throw new Error(`Scripted ${step} failure`);
  return answer();
}

export const FAKE_WEARER_PROFILE: WearerProfile = {
  name: "Demo Wearer",
  summary: [
    "Computer science student at the University of Dubai, graduating in June 2027.",
    "Writes Swift and TypeScript every day and ships small apps end to end.",
    "Built StudyLoop, an iOS study planner in SwiftUI with 1,200 weekly users on the App Store.",
    "Built Backchannel, an app for Even G2 smart glasses that briefs you before a conversation.",
    "Interned at Mintline, a Dubai payments startup, in summer 2026, shipping the refund flow in Swift.",
    "Looking for a software engineering internship for summer 2027.",
  ].join(" "),
};

export const FAKE_PLAYBOOK: readonly string[] = [
  "Lead with something you built, not your resume.",
  "Ask one specific question before you make the ask.",
];

type FakePerson = {
  person: PersonFinding;
  posts: Finding[];
  web: Finding[];
  x: Finding[];
};

const FAKE_PEOPLE: Readonly<Record<string, FakePerson>> = {
  "tim cook": {
    person: {
      headline: "CEO of Apple",
      finding: {
        title: "Tim Cook - Chief Executive Officer - Apple | LinkedIn",
        url: "https://www.linkedin.com/in/tim-cook-apple",
        text: "Tim Cook is the CEO of Apple. He joined Apple in 1998 to run worldwide operations and became CEO in 2011. He speaks often about coding education, accessibility, and privacy.",
        label: "LinkedIn profile",
      },
    },
    posts: [
      {
        title: "Tim Cook on LinkedIn: Swift Student Challenge winners",
        url: "https://www.linkedin.com/posts/tim-cook-apple_swift-student-challenge-activity-7401",
        text: "Congratulations to this year's Swift Student Challenge winners, many of whom shipped apps that people use every day. Several of them built their first app in high school. Keep building.",
        publishedAt: "2026-11-18",
        label: "LinkedIn, Nov 18",
      },
      {
        title: "Tim Cook on LinkedIn: Apple Developer Academy in Detroit",
        url: "https://www.linkedin.com/posts/tim-cook-apple_developer-academy-activity-7398",
        text: "Students at the Apple Developer Academy in Detroit showed me apps built for their own neighborhoods. The ones who stood out could explain every design decision.",
        publishedAt: "2026-11-04",
        label: "LinkedIn, Nov 4",
      },
    ],
    web: [
      {
        title: "Tim Cook on what Apple looks for in early-career engineers",
        url: "https://news.example.com/2026/10/tim-cook-early-career-engineers",
        text: "Asked what Apple looks for in interns, Cook said curiosity and a record of shipping matter more than a perfect resume. He said Apple wants people who have built something and learned from users.",
        publishedAt: "2026-10-02",
        label: "Interview, Oct 2",
      },
    ],
    x: [
      {
        title: "Tim Cook on X",
        url: "https://x.com/tim_cook/status/1991000000000000001",
        text: "Our interns this summer asked the hardest questions in the room. That is exactly what we hope for.",
        publishedAt: "2026-11-21",
        label: "X, Nov 21",
      },
      {
        title: "Tim Cook on X",
        url: "https://x.com/tim_cook/status/1988000000000000002",
        text: "Accessibility is a core value at Apple. Every app should work for everyone.",
        publishedAt: "2026-11-10",
        label: "X, Nov 10",
      },
    ],
  },
  "elena volkova": {
    person: {
      headline: "Head of Ecosystem at TonX, runs Demo Day selection",
      finding: {
        title: "Elena Volkova - Head of Ecosystem - TonX | LinkedIn",
        url: "https://www.linkedin.com/in/elena-volkova-tonx",
        text: "Elena Volkova leads ecosystem at TonX, the TON accelerator. She selects the teams for TonX Demo Day and mentors founders building Telegram Mini Apps.",
        label: "LinkedIn profile",
      },
    },
    posts: [
      {
        title: "Elena Volkova on LinkedIn: TonX Demo Day call for teams",
        url: "https://www.linkedin.com/posts/elena-volkova-tonx_demo-day-activity-7400",
        text: "TonX Demo Day wants hardware teams with real users this December. Send traction before you send a deck.",
        publishedAt: "2026-11-18",
        label: "LinkedIn, Nov 18",
      },
      {
        title: "Elena Volkova on LinkedIn: wearables and Mini Apps",
        url: "https://www.linkedin.com/posts/elena-volkova-tonx_wearables-activity-7390",
        text: "Wearables are the next surface for Telegram Mini Apps. I want to see teams that prove it.",
        publishedAt: "2026-10-30",
        label: "LinkedIn, Oct 30",
      },
    ],
    web: [
      {
        title: "TonX Demo Day call for teams",
        url: "https://tonx.example/demo-day",
        text: "TonX Demo Day in December selects twelve teams. Applications close on December 5.",
        publishedAt: "2026-11-12",
        label: "TonX site, Nov 12",
      },
    ],
    x: [
      {
        title: "Elena Volkova on X",
        url: "https://x.com/elena_tonx/status/1991500000000000003",
        text: "Founders: traction first, pitch second.",
        publishedAt: "2026-11-21",
        label: "X, Nov 21",
      },
    ],
  },
  "alex chen": {
    person: {
      headline: "Partner at Sequoia, leads seed rounds in AI wearables",
      finding: {
        title: "Alex Chen - Partner - Sequoia | LinkedIn",
        url: "https://www.linkedin.com/in/alex-chen-sequoia",
        text: "Alex Chen is a partner at Sequoia who leads seed rounds in AI hardware and wearables.",
        label: "LinkedIn profile",
      },
    },
    posts: [
      {
        title: "Alex Chen on LinkedIn: what I look for in a seed pitch",
        url: "https://www.linkedin.com/posts/alex-chen-sequoia_seed-activity-7399",
        text: "The best seed pitches I heard this year opened with a live demo. Retention beats downloads.",
        publishedAt: "2026-11-15",
        label: "LinkedIn, Nov 15",
      },
      {
        title: "Alex Chen on LinkedIn: AI wearables thesis",
        url: "https://www.linkedin.com/posts/alex-chen-sequoia_wearables-activity-7385",
        text: "Glasses will be the first AI device people wear all day. We are backing teams early.",
        publishedAt: "2026-10-22",
        label: "LinkedIn, Oct 22",
      },
    ],
    web: [
      {
        title: "Sequoia's Alex Chen on the wearables seed market",
        url: "https://news.example.com/2026/11/alex-chen-wearables",
        text: "Chen said he wants weekly retention numbers before a first meeting.",
        publishedAt: "2026-11-08",
        label: "Article, Nov 8",
      },
    ],
    x: [
      {
        title: "Alex Chen on X",
        url: "https://x.com/alexchen/status/1990800000000000004",
        text: "Send me your retention curve, not your TAM slide.",
        publishedAt: "2026-11-19",
        label: "X, Nov 19",
      },
    ],
  },
};

function fakePerson(name: string): FakePerson | null {
  return FAKE_PEOPLE[name.trim().toLowerCase()] ?? null;
}

// added are the lines written since start, oldest first, as the Notion page holds them.
export function createFakeProfile(
  control: ResearchScriptControl,
  added: () => readonly string[] = () => [],
): ProfilePort {
  return {
    wearerProfile: () => scripted(control, "profile", () => FAKE_WEARER_PROFILE),
    playbook: () =>
      scripted(control, "playbook", () => [...[...added()].reverse(), ...FAKE_PLAYBOOK]),
    invalidatePlaybook: () => undefined,
  };
}

export function createFakeResearch(control: ResearchScriptControl): ResearchPort {
  return {
    person: ({ name }) => scripted(control, "people", () => fakePerson(name)?.person ?? null),
    posts: ({ name }) => scripted(control, "posts", () => fakePerson(name)?.posts ?? []),
    web: ({ name }) => scripted(control, "web", () => fakePerson(name)?.web ?? []),
  };
}

export function createFakeSocial(control: ResearchScriptControl): SocialPort {
  return {
    recentPosts: ({ name }) => scripted(control, "x", () => fakePerson(name)?.x ?? []),
  };
}
