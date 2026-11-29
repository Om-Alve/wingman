import {
  BRIEF_LIMITS,
  BRIEF_SLOTS,
  type Brief,
  type ContactDossier,
  fitsSlot,
  IF_ASKED_LIMITS,
  type IfAsked,
  LENS_LINE_CHARS,
  type LensSlot,
  lensWrap,
  wholeLine,
} from "@backchannel/shared";
import { repeatOf } from "../live/cues";
import { lessonText } from "../playbook";
import { cleanCueText, toPrintableAscii } from "../ports/cue";
import type { Finding, PersonFinding, WearerProfile } from "../ports/research";
import { firstWord, flat, sentences } from "../text";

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

export type BriefDraft = Required<
  Pick<
    Brief,
    "person" | "hooks" | "beliefs" | "history" | "angle" | "opener" | "ask" | "avoid" | "lessons"
  >
>;

// A line of a brief as the lens shows it: whole when it fits its slot, else cut back to its last
// sentence or clause that does, with no ellipsis. Empty when neither fits, and a list drops it.
export function slotLine(text: string, slot: LensSlot): string {
  return wholeLine(flat(text), (line) => fitsSlot(line, slot));
}

export function slotLines(lines: readonly string[], slot: LensSlot, limit: number): string[] {
  return lines
    .map((line) => slotLine(line, slot))
    .filter((line) => line !== "")
    .slice(0, limit);
}

// A brief cannot go without its headline or its opener. One with no sentence or clause that
// fits, which should be rare, keeps the words the lens has room for, still with no ellipsis.
export function requiredSlotLine(text: string, slot: LensSlot): string {
  const room = lensWrap(flat(text), LENS_LINE_CHARS - slot.mark.length).slice(0, slot.lines);
  return slotLine(text, slot) || room.join(" ");
}

// A lesson is the wearer's own playbook line, shown without the date and name in front of it. One
// that does not fit whole is dropped, never cut.
export const lessonFits = (line: string) => fitsSlot(lessonText(line), BRIEF_SLOTS.lesson);

// A generic warning is worse than none, so the model writes at most one.
export const BRIEF_AVOID_MAX = 1;

export const NO_PROFILE_ANGLE = "Add your profile in Notion for a tailored angle";

const ANGLE_SENTENCES = 2;

const flatAscii = (text: string) => toPrintableAscii(flat(text));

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
    lensWrap(answer).length <= IF_ASKED_LIMITS.answerLines
  );
}

// Each answer is cut to a memory cue as a live cue is. A question that does not fit is dropped,
// never cut. A question asked twice is dropped, and so is an answer the live repeat rule would
// drop after the opener, the ask, or an earlier answer in the bank.
export function keepIfAsked(
  items: readonly IfAsked[],
  said: Pick<BriefDraft, "opener" | "ask">,
): IfAsked[] {
  const seen = new Set<string>();
  const kept: IfAsked[] = [];
  const shown = [said.opener, said.ask].filter((line) => line !== "");
  for (const item of items) {
    const prepared = { question: flatAscii(item.question), answer: cleanCueText(item.answer) };
    const key = questionKey(prepared.question);
    if (!fitsTheLens(prepared) || key === "" || seen.has(key)) continue;
    const earlier = [...shown, ...kept.map(({ answer }) => answer)];
    if (repeatOf(prepared.answer, earlier) !== null) continue;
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
      text: slotLine(sentences(finding.text)[0] ?? "", BRIEF_SLOTS.hook),
      source: finding.label,
    }))
    .filter((hook) => hook.text !== "")
    .slice(0, BRIEF_LIMITS.hooks);
}

function historyOf(record: ContactDossier | null): string[] {
  if (record === null) return [];
  return slotLines(
    [record.lastTouchpoint, record.note ?? ""],
    BRIEF_SLOTS.history,
    BRIEF_LIMITS.history,
  );
}

function angleOf(profile: WearerProfile | null): string[] {
  if (profile === null) return [NO_PROFILE_ANGLE];
  return slotLines(
    sentences(profile.summary)
      .slice(0, ANGLE_SENTENCES)
      .map((sentence) => `You: ${sentence}`),
    BRIEF_SLOTS.angle,
    BRIEF_LIMITS.angle,
  );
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
  return requiredSlotLine(`${greeting}${mention}`, BRIEF_SLOTS.opener);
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
      headline: requiredSlotLine(headlineOf(input), BRIEF_SLOTS.headline),
    },
    hooks,
    beliefs: [],
    history: historyOf(input.record),
    angle: angleOf(input.profile),
    opener: openerOf(input, hooks),
    ask: input.goal === "" ? "" : slotLine(`Could we talk about ${input.goal}?`, BRIEF_SLOTS.ask),
    avoid: [],
    lessons: input.playbook
      .map(flat)
      .filter((lesson) => lesson !== "" && lessonFits(lesson))
      .slice(0, BRIEF_LIMITS.lessons),
  };
}
