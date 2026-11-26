import { BRIEF_LIMITS, type ContactDossier } from "@backchannel/shared";
import { z } from "zod";
import { lessonText } from "../playbook";
import type { Finding } from "../ports/research";
import { comparable, tidy, tidyAll } from "../text";
import {
  BRIEF_AVOID_MAX,
  BRIEF_TEXT_LIMITS,
  type BriefDraft,
  type BriefInput,
  NO_PROFILE_ANGLE,
} from "./draft";

// The prompt, the answer's shape, and the reader every model that writes a brief shares. Each
// adapter adds only how it asks for the structured answer.

const FINDING_PROMPT_CHARS = 500;
// A professional profile carries the person's experience after the headline and the about section.
const PROFILE_PROMPT_CHARS = 1_200;

// Measured on the brief model: told 95 characters, it wrote angle lines of 100 to 110.
export const BRIEF_LINE_TARGET_WORDS = 12;

export const BRIEF_INSTRUCTIONS = [
  "You write a brief for someone wearing smart glasses. They read it seconds before walking over to talk to a person, so every line must be short and usable at a glance.",
  "The message gives the wearer's profile verbatim, their goal, what public research found about the person (each finding with a label and a date), the wearer's own record of the person, and the wearer's playbook of lessons from earlier conversations.",
  "Nothing may be invented. Use only facts stated in the message. When research is thin, write a short brief and leave lists empty rather than pad them with generic advice. When no finding is about this person, the headline gives only the name and company the wearer said, and hooks are empty.",
  "Whenever a line mentions the wearer, in angle or opener, restate the profile with its own numbers and nouns. Do not add who their users are, why they built something, or any other detail the profile does not state.",
  "headline: who the person is, in one plain factual line from the findings, with no praise words. role: their job title only when a finding states it.",
  "hooks: things the person said, posted, or did recently, not lines restating their profile, newest first, each taken from one finding and phrased so the wearer can mention it. source is that finding's label, copied exactly. Prefer findings from the last twelve months; use an older one only when it bears on the goal, and then give its year.",
  "history: lines from the wearer's own record of the person. Empty when there is no record.",
  "angle: each line is one sentence that speaks to the wearer as 'you' and ties one specific fact from the wearer's profile to one specific fact about the person from a finding, or, when no finding links well, to the goal. Never stretch a weak link to the person. Never state anything about the wearer that the profile does not say.",
  `When there is no profile, angle is the one line '${NO_PROFILE_ANGLE}'.`,
  "opener: what the wearer says first, in the first person, addressing the person by first name and referring to one specific thing about them. One or two short sentences, at most 25 words, easy to say in one breath. Do not claim the wearer read, felt, or remembered anything.",
  "ask: the concrete ask for the goal, one first-person question. Empty when there is no goal.",
  `avoid: at most ${BRIEF_AVOID_MAX} line on what not to do with this person, when a finding, the goal, the record, or a playbook line supports a specific one, such as a topic the findings show is sensitive for them or a mistake this goal invites. A generic warning is worse than none, so leave avoid empty rather than write one.`,
  "lessons: the playbook holds lessons about how this wearer talks, newest first, learned with other people and other goals. Copy exactly the lines whose advice could change what the wearer says in this conversation, newest first. A lesson about how to ask, answer, or back up a claim applies here even though it came from a different conversation. Empty only when no line could apply.",
  `At most ${BRIEF_LIMITS.hooks} hooks, ${BRIEF_LIMITS.history} history lines, ${BRIEF_LIMITS.angle} angle lines, ${BRIEF_AVOID_MAX} avoid line, and ${BRIEF_LIMITS.lessons} lessons.`,
  `Character limits: headline ${BRIEF_TEXT_LIMITS.headline}, each hook ${BRIEF_TEXT_LIMITS.hook}, each angle line ${BRIEF_TEXT_LIMITS.angle}, opener ${BRIEF_TEXT_LIMITS.opener}, ask ${BRIEF_TEXT_LIMITS.ask}, each avoid line ${BRIEF_TEXT_LIMITS.avoid}, each lesson ${BRIEF_TEXT_LIMITS.lessons}, each history line ${BRIEF_TEXT_LIMITS.history}.`,
  `The lens shows two lines of about 100 characters, so write each hook and each angle line in at most ${BRIEF_TEXT_LIMITS.angle} characters. Aim for ${BRIEF_LINE_TARGET_WORDS} words or fewer, because a longer line is cut off mid-sentence.`,
  "Plain sentences. No emojis, no markdown.",
].join(" ");

const STRING_LIST = { type: "array", items: { type: "string" } } as const;

export type ObjectSchema = {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
};

// JSON Schema for the answer, as a tool's input or a response format.
export const BRIEF_JSON_SCHEMA: ObjectSchema = {
  type: "object",
  properties: {
    person: {
      type: "object",
      properties: {
        name: { type: "string" },
        company: { type: "string", description: "Empty when unknown." },
        role: { type: "string", description: "Omit unless a finding states it." },
        headline: { type: "string" },
      },
      required: ["name", "company", "headline"],
    },
    hooks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          source: { type: "string", description: "The finding's label, copied exactly." },
        },
        required: ["text", "source"],
      },
    },
    history: STRING_LIST,
    angle: STRING_LIST,
    opener: { type: "string" },
    ask: { type: "string" },
    avoid: STRING_LIST,
    lessons: { ...STRING_LIST, description: "Playbook lines copied exactly." },
  },
  required: ["person", "hooks", "history", "angle", "opener", "ask", "avoid", "lessons"],
};

const BriefAnswerSchema = z.object({
  person: z.object({
    name: z.string(),
    company: z.string().default(""),
    role: z.string().nullish(),
    headline: z.string(),
  }),
  hooks: z.array(z.object({ text: z.string(), source: z.string() })).default([]),
  history: z.array(z.string()).default([]),
  angle: z.array(z.string()).default([]),
  opener: z.string(),
  ask: z.string().default(""),
  avoid: z.array(z.string()).default([]),
  lessons: z.array(z.string()).default([]),
});

function describeFinding(finding: Finding, maxChars = FINDING_PROMPT_CHARS): string {
  const date = finding.publishedAt === undefined ? "" : `, dated ${finding.publishedAt}`;
  return `- Label "${finding.label}"${date}. ${finding.title}: ${tidy(finding.text, maxChars)}`;
}

function findingLines(findings: readonly Finding[]): string[] {
  return findings.length === 0 ? ["(none)"] : findings.map((finding) => describeFinding(finding));
}

function recordLines(record: ContactDossier | null): string[] {
  if (record === null) return ["(none)"];
  return [
    `- Last touchpoint: ${record.lastTouchpoint}`,
    ...(record.note === undefined ? [] : [`- Note: ${record.note}`]),
    ...record.touchpoints.map((touchpoint) => `- Earlier: ${touchpoint}`),
    ...record.hooks.map((hook) => `- Open item: ${hook}`),
  ];
}

export function briefMessage(input: BriefInput): string {
  const { profile, personFinding, playbook } = input;
  return [
    `Today: ${input.today}`,
    "",
    profile === null ? "Wearer profile: (none)" : `Wearer: ${profile.name}`,
    ...(profile === null ? [] : ["Wearer profile:", profile.summary]),
    "",
    `Goal: ${input.goal === "" ? "(none stated)" : input.goal}`,
    `Person: ${input.person}`,
    `Company: ${input.company === "" ? "(not named)" : input.company}`,
    "",
    "Professional profile:",
    personFinding === null
      ? "(none)"
      : `${personFinding.headline}\n${describeFinding(personFinding.finding, PROFILE_PROMPT_CHARS)}`,
    "",
    "Recent posts:",
    ...findingLines(input.posts),
    "",
    "Posts on X:",
    ...findingLines(input.social),
    "",
    "Web pages:",
    ...findingLines(input.web),
    "",
    "The wearer's own record of this person:",
    ...recordLines(input.record),
    "",
    "Playbook:",
    ...(playbook.length === 0 ? ["(none)"] : playbook.map((lesson) => `- ${lesson}`)),
  ].join("\n");
}

const sourceLabel = (source: string) =>
  tidy(source.replace(/^\[(.*)\]$/, "$1"), BRIEF_TEXT_LIMITS.hook);

export type BriefReading = { ok: true; value: BriefDraft } | { ok: false; reason: string };

// A hook must name a finding the research returned and a lesson must come from the playbook, so
// a model cannot cite a source or a lesson that does not exist.
export function readBriefAnswer(answer: unknown, input: BriefInput, label: string): BriefReading {
  const parsed = BriefAnswerSchema.safeParse(answer);
  if (!parsed.success) return { ok: false, reason: `${label} failed the schema` };
  const draft = parsed.data;

  const headline = tidy(draft.person.headline, BRIEF_TEXT_LIMITS.headline);
  const opener = tidy(draft.opener, BRIEF_TEXT_LIMITS.opener);
  if (headline === "" || opener === "") return { ok: false, reason: "no headline or opener" };

  const labels = new Set(
    [input.personFinding?.finding, ...input.posts, ...input.social, ...input.web].flatMap(
      (finding) => (finding === undefined ? [] : [finding.label]),
    ),
  );
  // The model often copies a written line without the date and name the debrief put in front.
  const playbook = new Set(
    input.playbook.flatMap((line) =>
      [line, lessonText(line)].map((lesson) => comparable(tidy(lesson, BRIEF_TEXT_LIMITS.lessons))),
    ),
  );
  const role = tidy(draft.person.role ?? "", BRIEF_TEXT_LIMITS.headline);
  return {
    ok: true,
    value: {
      person: {
        name: tidy(draft.person.name, BRIEF_TEXT_LIMITS.headline) || input.person,
        company: tidy(draft.person.company, BRIEF_TEXT_LIMITS.headline) || input.company,
        ...(role === "" ? {} : { role }),
        headline,
      },
      hooks: draft.hooks
        .map((hook) => ({
          text: tidy(hook.text, BRIEF_TEXT_LIMITS.hook),
          source: sourceLabel(hook.source),
        }))
        .filter((hook) => hook.text !== "" && labels.has(hook.source))
        .slice(0, BRIEF_LIMITS.hooks),
      history: tidyAll(draft.history, BRIEF_TEXT_LIMITS.history, BRIEF_LIMITS.history),
      angle: tidyAll(draft.angle, BRIEF_TEXT_LIMITS.angle, BRIEF_LIMITS.angle),
      opener,
      ask: tidy(draft.ask, BRIEF_TEXT_LIMITS.ask),
      avoid: tidyAll(draft.avoid, BRIEF_TEXT_LIMITS.avoid, BRIEF_AVOID_MAX),
      lessons: tidyAll(
        draft.lessons.filter((lesson) =>
          playbook.has(comparable(tidy(lesson, BRIEF_TEXT_LIMITS.lessons))),
        ),
        BRIEF_TEXT_LIMITS.lessons,
        BRIEF_LIMITS.lessons,
      ),
    },
  };
}
