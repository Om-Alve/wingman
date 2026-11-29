import type { Brief, ContactDossier } from "@wingman/shared";
import type { BriefInput } from "./briefs/draft";
import type { BriefIntent } from "./briefs/service";
import { fixtureContact } from "./dev/seed";
import type { UtteranceSession } from "./intents/service";
import type { PlanExecutionDeps } from "./plans/execution";
import type { Finding, PersonFinding } from "./ports/research";
import type { ServiceConfig, ServiceDeps } from "./services";

export const ELENA = fixtureContact("elena-volkova");
export const ALEX = fixtureContact("alex-chen");

// A relay with no keys: every adapter is its fake.
export const OFFLINE_CONFIG: ServiceConfig = {
  deepgram: null,
  anthropic: null,
  openAiCompat: null,
  exa: null,
  notion: null,
  x: null,
  timeZone: "Asia/Dubai",
  researchTimeoutMs: 8_000,
  live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  demoMeeting: true,
  briefWriter: { provider: "claude" },
};

export type FakeDeps = ServiceDeps & { setNow(iso: string): void; advance(ms: number): void };

export function fakeDeps(
  startIso: string,
  {
    ids = [],
    codes = [],
    tokens = [],
  }: { ids?: readonly string[]; codes?: readonly string[]; tokens?: readonly string[] } = {},
): FakeDeps {
  let now = new Date(startIso);
  let nextId = 0;
  let nextCode = 0;
  let nextToken = 0;
  return {
    now: () => now,
    newId: () => ids[nextId++] ?? `id_${nextId}`,
    randomCode: () => codes[nextCode++] ?? String(100_000 + nextCode),
    randomToken: () => tokens[nextToken++] ?? `token_${nextToken}`,
    setNow(iso) {
      now = new Date(iso);
    },
    advance(ms) {
      now = new Date(now.getTime() + ms);
    },
  };
}

export type RecordingSession = UtteranceSession & { started: BriefIntent[] };

export function recordingSession(): RecordingSession {
  const started: BriefIntent[] = [];
  return { started, startBrief: (intent) => started.push(intent) };
}

export const TIM_PROFILE_FINDING: PersonFinding = {
  headline: "CEO of Apple",
  finding: {
    title: "Tim Cook | LinkedIn",
    url: "https://www.linkedin.com/in/tim",
    text: "Tim Cook is the CEO of Apple.",
    label: "LinkedIn profile",
  },
};

export const TIM_POST: Finding = {
  title: "Tim Cook on LinkedIn: Swift Student Challenge",
  url: "https://www.linkedin.com/posts/tim-1",
  text: "Congratulations to the Swift Student Challenge winners. Keep building.",
  publishedAt: "2026-11-18",
  label: "LinkedIn, Nov 18",
};

export const TIM_OLD_POST: Finding = {
  title: "Tim Cook on LinkedIn: Detroit",
  url: "https://www.linkedin.com/posts/tim-2",
  text: "Students in Detroit showed me apps for their neighborhoods.",
  publishedAt: "2026-11-04",
  label: "LinkedIn, Nov 4",
};

export const TIM_TWEET: Finding = {
  title: "Tim Cook on X",
  url: "https://x.com/tim_cook/status/1",
  text: "Our interns asked the hardest questions! That is what we hope for.",
  publishedAt: "2026-11-21",
  label: "X, Nov 21",
};

export const TIM_PAGE: Finding = {
  title: "Tim Cook on early-career engineers",
  url: "https://news.example.com/tim",
  text: "Cook said shipping matters more than a perfect resume. He wants builders.",
  publishedAt: "2026-10-02",
  label: "Interview, Oct 2",
};

export const TIM_RECORD: ContactDossier = {
  id: "tim-cook",
  name: "Tim Cook",
  company: "Apple",
  note: "Met at WWDC",
  lastTouchpoint: 'Email Oct 1: "Thanks for the note"',
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["gmail"],
};

export const TIM_BRIEF_INPUT: BriefInput = {
  person: "Tim Cook",
  company: "Apple",
  goal: "an internship",
  today: "2026-11-26",
  profile: {
    name: "Demo Wearer",
    summary:
      "Student who writes Swift. Built StudyLoop with 1,200 weekly users. Interned at Mintline.",
  },
  playbook: [
    "Lead with something you built.",
    "Ask one specific question first.",
    "Bring numbers.",
  ],
  record: TIM_RECORD,
  personFinding: TIM_PROFILE_FINDING,
  posts: [TIM_OLD_POST, TIM_POST],
  web: [TIM_PAGE],
  social: [TIM_TWEET],
};

export const TIM_BRIEF: Brief = {
  id: "brief-tim",
  person: { name: "Tim Cook", company: "Apple", role: "CEO", headline: "CEO of Apple" },
  goal: "an internship",
  hooks: [{ text: "Praised Swift Student Challenge winners", source: "LinkedIn, Nov 18" }],
  history: [],
  angle: ["You: StudyLoop has 1,200 weekly users, the shipping record he asks for."],
  opener: "Tim, the Swift Student Challenge post made me want to say hello.",
  ask: "Could I apply for a software engineering internship next summer?",
  avoid: ["Do not pitch a product"],
  lessons: ["Lead with something you built."],
  sources: [{ title: "Tim Cook | LinkedIn", url: "https://www.linkedin.com/in/tim" }],
  coverage: "rich",
  createdAt: "2026-11-26T09:00:00.000Z",
};

// Plan execution for flows that never execute a debrief.
export const NO_DEBRIEFS: Pick<PlanExecutionDeps, "debriefs" | "conversations"> = {
  debriefs: { pending: () => null, drop: () => undefined },
  conversations: { save: () => undefined },
};
