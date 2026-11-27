import {
  BRIEF_LIMITS,
  type Brief,
  type ContactDossier,
  IF_ASKED_LIMITS,
  type IfAsked,
} from "@backchannel/shared";
import { repeatOf } from "../live/cues";
import { sharedWith } from "../live/words";
import { cleanCueText, toPrintableAscii } from "../ports/cue";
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

// An answer this close to the opener or the ask repeats a line the wearer already has.
const IF_ASKED_MAX_SHARED = 0.6;

// The lines the lens needs for a text, wrapping on spaces as it does.
export function lensLineCount(text: string, width: number = IF_ASKED_LIMITS.lineChars): number {
  let lines = 0;
  let line = 0;
  for (const word of text.split(" ").filter((part) => part !== "")) {
    if (line > 0 && line + 1 + word.length <= width) {
      line += 1 + word.length;
      continue;
    }
    if (line > 0) lines += 1;
    lines += Math.floor((word.length - 1) / width);
    line = word.length - Math.floor((word.length - 1) / width) * width;
  }
  return line > 0 ? lines + 1 : lines;
}

const flatAscii = (text: string) => toPrintableAscii(tidy(text, Number.MAX_SAFE_INTEGER));

const questionKey = (question: string) =>
  question
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function fitsTheLens({ question, answer }: IfAsked): boolean {
  return (
    question !== "" &&
    answer !== "" &&
    question.length <= IF_ASKED_LIMITS.question &&
    answer.length <= IF_ASKED_LIMITS.answer &&
    lensLineCount(answer) <= IF_ASKED_LIMITS.answerLines
  );
}

// Each answer is cut to a memory cue as a live cue is. A question that does not fit is dropped,
// never cut. A question asked twice, an answer that repeats the opener or the ask, and an answer
// the live repeat rule would drop after an earlier one in the bank was sent, are dropped too.
export function keepIfAsked(
  items: readonly IfAsked[],
  said: Pick<BriefDraft, "opener" | "ask">,
): IfAsked[] {
  const seen = new Set<string>();
  const kept: IfAsked[] = [];
  for (const item of items) {
    const prepared = { question: flatAscii(item.question), answer: cleanCueText(item.answer) };
    const key = questionKey(prepared.question);
    if (!fitsTheLens(prepared) || key === "" || seen.has(key)) continue;
    const repeats = [said.opener, said.ask].some(
      (line) => line !== "" && sharedWith(prepared.answer, line) >= IF_ASKED_MAX_SHARED,
    );
    const earlier = kept.map(({ answer }) => ({ from: "cue" as const, text: answer }));
    if (repeats || repeatOf(prepared.answer, earlier) !== null) continue;
    seen.add(key);
    kept.push(prepared);
  }
  return kept.slice(0, BRIEF_LIMITS.ifAsked);
}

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

// Without a model nothing can be predicted, so the rules prepare two plain questions, with
// answers that claim nothing beyond the profile.
export function prepareAnswersByRules({ goal, profile }: BriefInput): IfAsked[] {
  const [first] = profile === null ? [] : sentences(profile.summary);
  return [
    ...(goal === ""
      ? []
      : [{ question: "Why should I help you?", answer: "Ask what they need first" }]),
    ...(first === undefined ? [] : [{ question: "Tell me about yourself.", answer: first }]),
  ];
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
