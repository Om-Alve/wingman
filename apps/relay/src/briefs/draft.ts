import { BRIEF_LIMITS, type Brief, type ContactDossier } from "@backchannel/shared";
import type { Finding, PersonFinding, WearerProfile } from "../ports/research";
import { firstWord, sentences, tidy } from "../text";

export type BriefInput = {
  person: string;
  company: string;
  goal: string;
  today: string;
  profile: WearerProfile | null;
  playbook: string[];
  record: ContactDossier | null;
  personFinding: PersonFinding | null;
  posts: Finding[];
  web: Finding[];
  social: Finding[];
};

export type BriefDraft = Pick<
  Brief,
  "person" | "hooks" | "history" | "angle" | "opener" | "ask" | "avoid" | "lessons"
>;

// Two lens lines hold about 100 characters, so hooks and angle lines stop short of that.
export const BRIEF_TEXT_LIMITS = {
  headline: 80,
  hook: 95,
  angle: 95,
  opener: 160,
  ask: 120,
  avoid: 80,
  lessons: 110,
  history: 90,
} as const;

// A generic warning is worse than none, so the model writes at most one.
export const BRIEF_AVOID_MAX = 1;

export const NO_PROFILE_ANGLE = "Add your profile in Notion for a tailored angle";

const ANGLE_SENTENCES = 2;

export function newestFirst(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
}

function headlineOf({ person, company, personFinding }: BriefInput): string {
  if (personFinding !== null) return personFinding.headline;
  return company === "" ? person : `${person} at ${company}`;
}

function hooksOf({ posts, social, web }: BriefInput): BriefDraft["hooks"] {
  return [...newestFirst([...posts, ...social]), ...newestFirst(web)]
    .map((finding) => ({
      text: tidy(sentences(finding.text)[0] ?? "", BRIEF_TEXT_LIMITS.hook),
      source: finding.label,
    }))
    .filter((hook) => hook.text !== "")
    .slice(0, BRIEF_LIMITS.hooks);
}

function historyOf(record: ContactDossier | null): string[] {
  if (record === null) return [];
  return [record.lastTouchpoint, record.note ?? ""]
    .map((line) => tidy(line, BRIEF_TEXT_LIMITS.history))
    .filter((line) => line !== "");
}

function angleOf(profile: WearerProfile | null): string[] {
  if (profile === null) return [NO_PROFILE_ANGLE];
  return sentences(profile.summary)
    .slice(0, ANGLE_SENTENCES)
    .map((sentence) => tidy(`You: ${sentence}`, BRIEF_TEXT_LIMITS.angle));
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function openerOf(input: BriefInput, hooks: BriefDraft["hooks"]): string {
  const greeting =
    input.profile === null
      ? `Hi ${firstWord(input.person)}, nice to meet you.`
      : `Hi ${firstWord(input.person)}, I'm ${firstWord(input.profile.name)}.`;
  const [hook] = hooks;
  const mention =
    hook === undefined ? "" : ` I saw ${lowerFirst(hook.text.replace(/[.!?]+$/, ""))}.`;
  return tidy(`${greeting}${mention}`, BRIEF_TEXT_LIMITS.opener);
}

export function writeBriefByRules(input: BriefInput): BriefDraft {
  const hooks = hooksOf(input);
  return {
    person: {
      name: input.person,
      company: input.company,
      headline: tidy(headlineOf(input), BRIEF_TEXT_LIMITS.headline),
    },
    hooks,
    history: historyOf(input.record).slice(0, BRIEF_LIMITS.history),
    angle: angleOf(input.profile),
    opener: openerOf(input, hooks),
    ask: input.goal === "" ? "" : tidy(`Could we talk about ${input.goal}?`, BRIEF_TEXT_LIMITS.ask),
    avoid: [],
    lessons: input.playbook
      .slice(0, BRIEF_LIMITS.lessons)
      .map((lesson) => tidy(lesson, BRIEF_TEXT_LIMITS.lessons)),
  };
}
