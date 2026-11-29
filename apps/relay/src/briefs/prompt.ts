import {
  BRIEF_LIMITS,
  BRIEF_SLOTS,
  type ContactDossier,
  type IfAsked,
  LENS_LINE_CHARS,
  MEMORY_CUE_MAX_WORDS,
  MEMORY_CUE_WORDS,
} from "@backchannel/shared";
import { z } from "zod";
import { lessonText } from "../playbook";
import type { Finding } from "../ports/research";
import { comparable, flat, tidy } from "../text";
import {
  BRIEF_AVOID_MAX,
  type BriefDraft,
  type BriefInput,
  lessonFits,
  NO_PROFILE_ANGLE,
  requiredSlotLine,
  slotLine,
  slotLines,
} from "./draft";

// The prompt, the answer's shape, and the reader every model that writes a brief shares. Each
// adapter adds only how it asks for the structured answer.

const FINDING_PROMPT_CHARS = 500;
// A professional profile carries the person's experience after the headline and the about section.
const PROFILE_PROMPT_CHARS = 1_200;

// The model cannot count characters: told 95, it wrote angle lines of 100 to 110. It is told
// words instead. Measured on the gym's cached briefs, a word of a brief line and the space after
// it take 6 to 7 characters, so a lens line holds 8 words.
const WORD_CHARS = 7;
export const LENS_LINE_WORDS = Math.floor(LENS_LINE_CHARS / WORD_CHARS);
// Three quarters of what a two-line slot holds, since the model overshoots: told 12 words, it
// wrote angle lines of 13 on average and 17 at most, and two lens lines hold about 16.
export const BRIEF_LINE_TARGET_WORDS = Math.floor(
  (BRIEF_SLOTS.hook.lines * LENS_LINE_WORDS * 3) / 4,
);

export const BRIEF_INSTRUCTIONS = [
  "You write a brief for someone wearing smart glasses. They read it seconds before walking over to talk to a person, so every line must be short and usable at a glance.",
  "The message gives the wearer's profile verbatim, their goal, what public research found about the person (each finding with a label and a date), the wearer's own record of the person, and the wearer's playbook of lessons from earlier conversations.",
  "Nothing may be invented. Use only facts stated in the message. When research is thin, write a short brief and leave lists empty rather than pad them with generic advice. When no finding is about this person, the headline gives only the name and company the wearer said, and hooks and beliefs are empty.",
  "Whenever a line mentions the wearer, in angle or opener, restate the profile with its own numbers and nouns. Do not add who their users are, why they built something, or any other detail the profile does not state.",
  "headline: who the person is, in one plain factual line from the findings, with no praise words. role: their job title only when a finding states it.",
  "companyLine: what the company does, in one plain factual line a newcomer would understand, starting with the company's name and taken from the findings, where the person's profile and the web pages usually say it. Empty when no finding says what the company does.",
  "hooks: things the person said, posted, or did recently, not lines restating their profile, newest first, each taken from one finding and phrased so the wearer can mention it. source is that finding's label, copied exactly. Prefer findings from the last twelve months; use an older one only when it bears on the goal, and then give its year.",
  "beliefs: what the person holds to. Each line is one view they have stated in a finding, a lasting principle or conviction rather than a recent event, phrased as theirs with no praise words, such as 'Believes AI makes early-career talent more valuable' or 'Bets the web must be rebuilt for agents'. A belief never repeats a hook: a hook is something they recently said or did that the wearer can mention, and a belief is what they hold to. Empty when no finding states one.",
  "history: lines from the wearer's own record of the person. Empty when there is no record.",
  "angle: each line is one sentence that speaks to the wearer as 'you' and ties one specific fact from the wearer's profile to one specific fact about the person from a finding, or, when no finding links well, to the goal. Never stretch a weak link to the person. Never state anything about the wearer that the profile does not say.",
  `When there is no profile, angle is the one line '${NO_PROFILE_ANGLE}'.`,
  "opener: what the wearer says first, in the first person, addressing the person by first name and referring to one specific thing about them. One or two short sentences, at most 25 words, easy to say in one breath. Do not claim the wearer read, felt, or remembered anything.",
  "ask: the concrete ask for the goal, one first-person question. Empty when there is no goal.",
  `avoid: at most ${BRIEF_AVOID_MAX} line on what not to do with this person, when a finding, the goal, the record, or a playbook line supports a specific one, such as a topic the findings show is sensitive for them or a mistake this goal invites. A generic warning is worse than none, so leave avoid empty rather than write one.`,
  "lessons: the playbook holds lessons about how this wearer talks, newest first, learned with other people and other goals. Copy exactly the lines whose advice could change what the wearer says in this conversation, newest first. A lesson about how to ask, answer, or back up a claim applies here even though it came from a different conversation. Empty only when no line could apply.",
  `At most ${BRIEF_LIMITS.hooks} hooks, ${BRIEF_LIMITS.beliefs} beliefs, ${BRIEF_LIMITS.history} history lines, ${BRIEF_LIMITS.angle} angle lines, ${BRIEF_AVOID_MAX} avoid line, and ${BRIEF_LIMITS.lessons} lessons.`,
  `The lens is narrow: one line of it holds about ${LENS_LINE_WORDS} words. Write the headline, companyLine, and each belief in ${LENS_LINE_WORDS} words or fewer, so each takes one line. Write each hook, history line, angle line, and avoid line, and the ask, in ${BRIEF_LINE_TARGET_WORDS} words or fewer, so each takes at most two. A longer line is cut back to its last whole sentence or clause, or left out when it has none.`,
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
        companyLine: {
          type: "string",
          description: "Empty when no finding says what the company does.",
        },
      },
      required: ["name", "company", "headline", "companyLine"],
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
    beliefs: STRING_LIST,
    history: STRING_LIST,
    angle: STRING_LIST,
    opener: { type: "string" },
    ask: { type: "string" },
    avoid: STRING_LIST,
    lessons: { ...STRING_LIST, description: "Playbook lines copied exactly." },
  },
  required: ["person", "hooks", "beliefs", "history", "angle", "opener", "ask", "avoid", "lessons"],
};

const BriefAnswerSchema = z.object({
  person: z.object({
    name: z.string(),
    company: z.string().default(""),
    role: z.string().nullish(),
    headline: z.string(),
    companyLine: z.string().nullish(),
  }),
  hooks: z.array(z.object({ text: z.string(), source: z.string() })).default([]),
  beliefs: z.array(z.string()).default([]),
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

const sourceLabel = (source: string) => flat(source.replace(/^\[(.*)\]$/, "$1"));

export type BriefReading = { ok: true; value: BriefDraft } | { ok: false; reason: string };

// A hook must name a finding the research returned and a lesson must come from the playbook, so
// a model cannot cite a source or a lesson that does not exist. Every line is held to its slot
// on the lens, so none reaches the wearer cut short.
export function readBriefAnswer(answer: unknown, input: BriefInput, label: string): BriefReading {
  const parsed = BriefAnswerSchema.safeParse(answer);
  if (!parsed.success) return { ok: false, reason: `${label} failed the schema` };
  const draft = parsed.data;

  const headline = requiredSlotLine(draft.person.headline, BRIEF_SLOTS.headline);
  const opener = requiredSlotLine(draft.opener, BRIEF_SLOTS.opener);
  if (headline === "" || opener === "") return { ok: false, reason: "no headline or opener" };

  const labels = new Set(
    [input.personFinding?.finding, ...input.posts, ...input.social, ...input.web].flatMap(
      (finding) => (finding === undefined ? [] : [finding.label]),
    ),
  );
  // The model often copies a written line without the date and name the debrief put in front.
  const playbook = new Set(
    input.playbook.flatMap((line) =>
      [line, lessonText(line)].map((lesson) => comparable(flat(lesson))),
    ),
  );
  const role = slotLine(draft.person.role ?? "", BRIEF_SLOTS.headline);
  const companyLine = slotLine(draft.person.companyLine ?? "", BRIEF_SLOTS.companyLine);
  return {
    ok: true,
    value: {
      person: {
        name: slotLine(draft.person.name, BRIEF_SLOTS.headline) || input.person,
        company: slotLine(draft.person.company, BRIEF_SLOTS.headline) || input.company,
        ...(role === "" ? {} : { role }),
        headline,
        ...(companyLine === "" ? {} : { companyLine }),
      },
      hooks: draft.hooks
        .map((hook) => ({
          text: slotLine(hook.text, BRIEF_SLOTS.hook),
          source: sourceLabel(hook.source),
        }))
        .filter((hook) => hook.text !== "" && labels.has(hook.source))
        .slice(0, BRIEF_LIMITS.hooks),
      beliefs: slotLines(draft.beliefs, BRIEF_SLOTS.belief, BRIEF_LIMITS.beliefs),
      history: slotLines(draft.history, BRIEF_SLOTS.history, BRIEF_LIMITS.history),
      angle: slotLines(draft.angle, BRIEF_SLOTS.angle, BRIEF_LIMITS.angle),
      opener,
      ask: slotLine(draft.ask, BRIEF_SLOTS.ask),
      avoid: slotLines(draft.avoid, BRIEF_SLOTS.avoid, BRIEF_AVOID_MAX),
      lessons: draft.lessons
        .map(flat)
        .filter((lesson) => lesson !== "" && playbook.has(comparable(lesson)) && lessonFits(lesson))
        .slice(0, BRIEF_LIMITS.lessons),
    },
  };
}

// Told the lens limit of 53, the model would overshoot it as it does the angle limit, so it is
// told less.
export const IF_ASKED_PROMPT_CHARS = { question: 45 } as const;

const CUE_LENGTH = `${MEMORY_CUE_WORDS.min} to ${MEMORY_CUE_WORDS.max} words`;

// A second call writes these beside the brief, so the brief is no slower for them. During the
// conversation the decision model picks the item a turn asks and its answer goes to the lens with
// no cue-model call, so each answer is a memory cue like a live one. As for live cues, the
// wearer's profile is the only source of claims about the wearer.
export const IF_ASKED_INSTRUCTIONS = [
  "You prepare someone wearing smart glasses for a conversation they are about to walk into.",
  `When the other person says something you predicted, the glasses show your prepared answer: a memory cue of ${CUE_LENGTH} the wearer takes in at a glance while keeping eye contact, then says in their own words.`,
  "The message gives the wearer's profile verbatim, their goal, what public research found about the person, the wearer's own record of the person, and the wearer's playbook of lessons from earlier conversations.",
  "ifAsked: a bank of the moments in this conversation where the wearer will need a line, each as what the person says and the cue the wearer needs.",
  "The first two or three items are the broad, open questions the person is likeliest to ask first, whatever the goal, such as tell me about yourself, what the wearer has built, why they want this, or why the person should pick them. Each answer names the wearer's strongest point from the profile for it.",
  "After them, cover all four kinds, likeliest first within each:",
  "1. hard questions about the wearer's experience, evidence, or results;",
  "2. objections, pushback, and scepticism, including the one the wearer would least like to hear and the doubt a sceptical person in their role would raise about the wearer's weakest point for this goal;",
  "3. probes into the wearer's projects, numbers, and fit for what they want;",
  "4. openings for the ask and next-step moments, such as the person asking what the wearer wants from them or what should happen next. Not a greeting, small talk, or why the wearer came over, which need no line.",
  "question: what the person would say, in their own words, one question or objection each.",
  `answer: a memory cue of ${CUE_LENGTH}, never more than ${MEMORY_CUE_MAX_WORDS}, in plain ASCII. A telegraphic trigger, not a sentence to read aloud: drop articles, pronouns, and filler, and keep the key name, number, or noun. Lead with a verb that says what to do with the point, such as Cite 40ms p95 proof, Mention Stripe migration win, Admit gap, pivot to Python, or Propose two-week pilot.`,
  "Every claim about the wearer comes from the profile and playbook, word for word where numbers and names are concerned. Invent no number, name, tool, or result, and add nothing about how often or how well the wearer does something. Put each piece of work where the profile puts it: a skill the profile lists is not a claim about the wearer's current job. When the profile has no good answer, the cue concedes the point plainly and turns to what the wearer can offer, such as Admit gap, offer to learn.",
  "No two questions cover the same ground and no two answers make the same point, so each answer is worth sending once. An answer never repeats the opener or the ask word for word.",
  `With no goal, or with nothing known about the person, write fewer, down to none. At most ${BRIEF_LIMITS.ifAsked} items, each question at most ${IF_ASKED_PROMPT_CHARS.question} characters, because an item that is too long is dropped.`,
  "No emojis, no markdown.",
].join(" ");

export const IF_ASKED_JSON_SCHEMA: ObjectSchema = {
  type: "object",
  properties: {
    ifAsked: {
      type: "array",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "What the person would say." },
          answer: {
            type: "string",
            description: `The wearer's memory cue back, ${CUE_LENGTH}.`,
          },
        },
        required: ["question", "answer"],
      },
    },
  },
  required: ["ifAsked"],
};

const IfAskedAnswerSchema = z.object({
  ifAsked: z.array(z.object({ question: z.string(), answer: z.string() })),
});

export type IfAskedReading = { ok: true; value: IfAsked[] } | { ok: false; reason: string };

// The brief service checks the items against the brief's opener and ask once both have arrived.
export function readIfAskedAnswer(answer: unknown, label: string): IfAskedReading {
  const parsed = IfAskedAnswerSchema.safeParse(answer);
  return parsed.success
    ? { ok: true, value: parsed.data.ifAsked }
    : { ok: false, reason: `${label} failed the schema` };
}
