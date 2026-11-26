import type Anthropic from "@anthropic-ai/sdk";
import {
  BRIEF_LIMITS,
  type ContactDossier,
  DEBRIEF_LIMITS,
  type Intent,
  IntentSchema,
  IsoDateTimeSchema,
  OutcomeSchema,
  type Speaker,
} from "@backchannel/shared";
import { z } from "zod";
import {
  BRIEF_AVOID_MAX,
  BRIEF_TEXT_LIMITS,
  type BriefDraft,
  type BriefInput,
  NO_PROFILE_ANGLE,
} from "../briefs/draft";
import {
  DEBRIEF_TEXT_LIMITS,
  type DebriefDraft,
  type DebriefInput,
  minutesLabel,
} from "../debrief/draft";
import { lessonText } from "../playbook";
import { tidy } from "../text";
import { weekdayName, zonedIso } from "../time-zone";
import { CUE_SYSTEM, type CueDraft, cueUserMessage, parseCueLine } from "./cue";
import type { DraftInput, FollowUpDraft, FollowUpInput, KnownPerson, LlmPort } from "./llm";
import type { Finding } from "./research";

type ResponseBlock = { type: string; text?: string; name?: string; input?: unknown };

export type MessagesRequest = Anthropic.MessageCreateParamsNonStreaming;

export type MessagesResponse = { stop_reason: string | null; content: readonly ResponseBlock[] };

export type MessagesClient = {
  messages: {
    create(request: MessagesRequest, options: { signal: AbortSignal }): Promise<MessagesResponse>;
  };
};

export type ClaudeLlmOptions = {
  client: MessagesClient;
  model: string;
  briefModel: string;
  fallback: LlmPort;
  timeoutMs?: number;
  followUpTimeoutMs?: number;
  briefTimeoutMs?: number;
  cueTimeoutMs?: number;
  debriefTimeoutMs?: number;
};

type Outcome<T> = { ok: true; value: T } | { ok: false; reason: string };

type Method = keyof LlmPort;

export const ROUTE_TOOL_NAME = "route_intent";
export const FOLLOW_UP_TOOL_NAME = "plan_follow_up";
export const BRIEF_TOOL_NAME = "write_brief";
export const DEBRIEF_TOOL_NAME = "write_debrief";

const DEFAULT_TIMEOUT_MS = 4_000;
// Measured on the deployed model: follow-up plans took 3.3 to over 4 seconds at low effort.
const DEFAULT_FOLLOW_UP_TIMEOUT_MS = 8_000;
const DEFAULT_BRIEF_TIMEOUT_MS = 25_000;
// Measured on the deployed model: a cue took 3.9 s at the median, with thinking always on.
const DEFAULT_CUE_TIMEOUT_MS = 8_000;
const DEFAULT_DEBRIEF_TIMEOUT_MS = 40_000;
// Thinking is always on for the deployed model, and thinking tokens count toward max_tokens.
const ROUTE_MAX_TOKENS = 1_000;
const DRAFT_MAX_TOKENS = 1_000;
const OPT_IN_MAX_CHARS = 140;
const INTRO_MAX_CHARS = 400;
const FOLLOW_UP_MAX_TOKENS = 2_000;
const FOLLOW_UP_MESSAGE_MAX_CHARS = 400;
const FOLLOW_UP_NOTE_MAX_CHARS = 200;
const BRIEF_MAX_TOKENS = 4_000;
const CUE_MAX_TOKENS = 2_000;
const DEBRIEF_MAX_TOKENS = 4_000;
const DEBRIEF_PROFILE_CHARS = 1_500;
const DEBRIEF_TRANSCRIPT_CHARS = 16_000;
const FINDING_PROMPT_CHARS = 500;
// A professional profile carries the person's experience after the headline and the about section.
const PROFILE_PROMPT_CHARS = 1_200;

// The deployed model rejects a forced tool_choice, so each structured call asks for its tool in
// the system prompt and treats a reply without that tool call as a failure.
function callTheTool(toolName: string): string {
  return `Always answer by calling the ${toolName} tool exactly once. Never answer in plain text.`;
}

const ROUTE_SYSTEM = [
  "You route one spoken command from someone wearing smart glasses at a networking event.",
  "Pick BRIEF when they name one person and say what they want from that person, such as 'Tim Cook from Apple, I want an internship'.",
  "For BRIEF, person is the name, company is the company they named or empty, and goal is what they want in their own words without the leading 'I want to' or 'I'd like to'.",
  "Pick LOOKUP when they name or describe one person and state no goal.",
  "Pick WARM_INTRO when they want two people connected.",
  "Pick FOLLOW_UP when they want something sent or scheduled after a conversation.",
  "Pick UNKNOWN when it is none of these.",
  "Speech recognition mangles names. When a name or description plausibly means a known person, use that person's full name exactly as listed, and their company.",
  "Keep context, asks, and goals short and in the wearer's words.",
  "Never invent people.",
  callTheTool(ROUTE_TOOL_NAME),
].join(" ");

const ROUTE_TOOL: Anthropic.Tool = {
  name: ROUTE_TOOL_NAME,
  description: "Record what the wearer asked for.",
  input_schema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["BRIEF", "LOOKUP", "WARM_INTRO", "FOLLOW_UP", "UNKNOWN"],
        description: "What the wearer asked for.",
      },
      company: {
        type: "string",
        description: "BRIEF only. The person's company as named, or empty when none was named.",
      },
      goal: {
        type: "string",
        description:
          "BRIEF only. What the wearer wants from the person, such as 'an internship' or 'pitch our seed round'.",
      },
      query: {
        type: "string",
        description:
          "LOOKUP only. The known person's full name, or the wearer's words when no known person matches.",
      },
      personA: {
        type: "string",
        description:
          "WARM_INTRO only. The person being introduced, the first one named in 'intro A to B'.",
      },
      personB: {
        type: "string",
        description:
          "WARM_INTRO only. The person A is introduced to. They are asked to opt in first.",
      },
      context: {
        type: "string",
        description:
          "WARM_INTRO only. Why they should meet, in a few of the wearer's words. 'a quick intro' when no reason is given.",
      },
      person: {
        type: "string",
        description: "BRIEF and FOLLOW_UP only. The person to brief on or follow up with.",
      },
      asks: {
        type: "array",
        items: { type: "string" },
        description:
          "FOLLOW_UP only. Each thing to send or schedule, one short item each, in the wearer's words.",
      },
    },
    required: ["kind"],
  },
};

const OPT_IN_SYSTEM = [
  "You write a Telegram message that a networking assistant sends for its user.",
  "Write one question to person B asking whether they want an introduction to person A.",
  "Name person A and their company, and give the reason.",
  `At most ${OPT_IN_MAX_CHARS} characters. No greeting, no emojis, no markdown.`,
  "Reply with the message only.",
].join(" ");

const INTRO_SYSTEM = [
  "You write a Telegram message that introduces two people who both agreed to meet.",
  "Write two or three sentences addressed to both people by first name.",
  "Say who each person is and why they should talk.",
  `At most ${INTRO_MAX_CHARS} characters. No emojis, no markdown.`,
  "Reply with the message only.",
].join(" ");

const FOLLOW_UP_SYSTEM = [
  "You plan the follow-up after someone wearing smart glasses met a person at a networking event.",
  "Write the Telegram message the wearer sends that person: thank them by first name, then cover each ask in one short sentence.",
  "When an ask mentions the deck and a deck URL is given, include the URL.",
  `The message is at most ${FOLLOW_UP_MESSAGE_MAX_CHARS} characters. No emojis, no markdown.`,
  `Write a one-line CRM note of the asks, at most ${FOLLOW_UP_NOTE_MAX_CHARS} characters.`,
  "Set meeting only when an ask names a day and a time: the next such time after now in the wearer's time zone, 30 minutes long, as ISO 8601 with that zone's offset.",
  "An hour from 1 to 7 with no am or pm means the afternoon.",
  "Title the meeting 'Coffee with <first name>' when the ask mentions coffee, else 'Meet <first name>'.",
  callTheTool(FOLLOW_UP_TOOL_NAME),
].join(" ");

const FOLLOW_UP_TOOL: Anthropic.Tool = {
  name: FOLLOW_UP_TOOL_NAME,
  description: "Record the follow-up message, the CRM note, and the meeting to hold.",
  input_schema: {
    type: "object",
    properties: {
      message: { type: "string", description: "The Telegram message to the person." },
      note: { type: "string", description: "The one-line CRM note." },
      meeting: {
        type: "object",
        description: "Only when an ask names a day and a time. Omit otherwise.",
        properties: {
          title: { type: "string" },
          startIso: { type: "string", description: "ISO 8601 with the zone's offset." },
          endIso: { type: "string", description: "ISO 8601 with the zone's offset." },
        },
        required: ["title", "startIso", "endIso"],
      },
    },
    required: ["message", "note"],
  },
};

const FollowUpToolInputSchema = z.object({
  message: z.string(),
  note: z.string(),
  meeting: z
    .object({ title: z.string(), startIso: IsoDateTimeSchema, endIso: IsoDateTimeSchema })
    .nullish(),
});

// Measured on the brief model: told 95 characters, it wrote angle lines of 100 to 110, and
// told 110 for debrief lines, it wrote up to 130.
const BRIEF_LINE_TARGET_WORDS = 12;
const DEBRIEF_LINE_TARGET_WORDS = 16;

const BRIEF_SYSTEM = [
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
  callTheTool(BRIEF_TOOL_NAME),
].join(" ");

const STRING_LIST = { type: "array", items: { type: "string" } } as const;

const BRIEF_TOOL: Anthropic.Tool = {
  name: BRIEF_TOOL_NAME,
  description: "Record the brief the wearer reads before the conversation.",
  input_schema: {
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
  },
};

const BriefToolInputSchema = z.object({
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

const DEBRIEF_SYSTEM = [
  "You write the debrief for someone wearing smart glasses, right after a face-to-face conversation.",
  "The message gives the transcript of the conversation the wearer just had. Speaker labels come from speech recognition and can be wrong, so reason from content as well as labels.",
  "The wearer wanted the goal stated in the message. Judge the outcome honestly against it: achieved only when the other person agreed to the thing itself, progress when a concrete next step exists, missed when the ask was declined or never made, unclear otherwise.",
  "recap: one sentence on what happened.",
  "wentWell and improve: specific to this conversation, each referring to something that was actually said, written to the wearer as you. Phrase each improve line as what to do next time, not as what went wrong.",
  "commitments: only things someone explicitly said they would do. A suggestion is not a commitment unless the other side said they would do it. owner is me for the wearer and them for the other person.",
  "nextStep: the single most useful thing for the wearer to do within two days, in one short sentence. Empty when there is nothing to do.",
  `lessons: at most ${DEBRIEF_LIMITS.lessons}. Each is one sentence about how the wearer talks, asks, or answers, that they could apply in a different conversation with a different person and a different goal. Phrase it as an instruction, ground it in something that happened here, and leave out this conversation's topic and product. Never restate a line that is already in the playbook.`,
  "If the transcript is too thin to judge, say so in the recap and return no lessons.",
  "Use only what the transcript, the brief, and the profile say. Never invent facts about the wearer or the other person.",
  `At most ${DEBRIEF_LIMITS.wentWell} wentWell lines, ${DEBRIEF_LIMITS.improve} improve lines, and ${DEBRIEF_LIMITS.commitments} commitments.`,
  `Character limits: recap ${DEBRIEF_TEXT_LIMITS.recap}, each wentWell line ${DEBRIEF_TEXT_LIMITS.wentWell}, each improve line ${DEBRIEF_TEXT_LIMITS.improve}, each commitment ${DEBRIEF_TEXT_LIMITS.commitment}, nextStep ${DEBRIEF_TEXT_LIMITS.nextStep}, each lesson ${DEBRIEF_TEXT_LIMITS.lesson}.`,
  `Aim for ${DEBRIEF_LINE_TARGET_WORDS} words or fewer in each wentWell, improve, and commitment line, and ${BRIEF_LINE_TARGET_WORDS} or fewer in each lesson, because a longer line is cut off mid-sentence.`,
  "Plain sentences. No emojis, no markdown.",
  callTheTool(DEBRIEF_TOOL_NAME),
].join(" ");

const DEBRIEF_TOOL: Anthropic.Tool = {
  name: DEBRIEF_TOOL_NAME,
  description: "Record the debrief of the conversation.",
  input_schema: {
    type: "object",
    properties: {
      outcome: { type: "string", enum: ["achieved", "progress", "missed", "unclear"] },
      recap: { type: "string" },
      wentWell: STRING_LIST,
      improve: STRING_LIST,
      commitments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            owner: { type: "string", enum: ["me", "them"] },
            text: { type: "string" },
          },
          required: ["owner", "text"],
        },
      },
      nextStep: { type: "string" },
      lessons: STRING_LIST,
    },
    required: ["outcome", "recap", "wentWell", "improve", "commitments", "nextStep", "lessons"],
  },
};

const DebriefToolInputSchema = z.object({
  outcome: OutcomeSchema,
  recap: z.string(),
  wentWell: z.array(z.string()).default([]),
  improve: z.array(z.string()).default([]),
  commitments: z.array(z.object({ owner: z.enum(["me", "them"]), text: z.string() })).default([]),
  nextStep: z.string().default(""),
  lessons: z.array(z.string()).default([]),
});

const SPEAKER_LABELS: Record<Speaker, string> = { me: "Wearer", them: "Them", unknown: "Unknown" };

// The newest turns that fit, oldest first, because the end of a conversation decides its outcome.
export function debriefTranscript(turns: DebriefInput["turns"]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (const turn of [...turns].reverse()) {
    const line = `${SPEAKER_LABELS[turn.speaker]}: ${turn.text}`;
    if (chars + line.length > DEBRIEF_TRANSCRIPT_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  const omitted = turns.length - lines.length;
  return [...(omitted === 0 ? [] : [`(${omitted} earlier turns omitted)`]), ...lines.reverse()];
}

function debriefBriefLines(brief: DebriefInput["brief"]): string[] {
  if (brief === null) return ["Brief: (none)"];
  const { person } = brief;
  return [
    `Brief on ${person.name}${person.company === "" ? "" : `, ${person.company}`}:`,
    `Headline: ${person.headline}`,
    ...(brief.ask === "" ? [] : [`Planned ask: ${brief.ask}`]),
  ];
}

export function debriefMessage(input: DebriefInput): string {
  const { wearer, playbook, cues } = input;
  return [
    `Goal: ${input.goal === "" ? "(none stated)" : input.goal}`,
    `Length: ${minutesLabel(input.minutes)}`,
    "",
    wearer === null ? "Wearer profile: (none)" : `Wearer: ${wearer.name}`,
    ...(wearer === null ? [] : ["Wearer profile:", tidy(wearer.summary, DEBRIEF_PROFILE_CHARS)]),
    "",
    ...debriefBriefLines(input.brief),
    "",
    "Playbook:",
    ...(playbook.length === 0 ? ["(none)"] : playbook.map((lesson) => `- ${lesson}`)),
    "",
    "Cues shown to the wearer, oldest first:",
    ...(cues.length === 0
      ? ["(none)"]
      : cues.map((cue) => `- ${cue.kind.toUpperCase()}: ${cue.text}`)),
    "",
    "Transcript, oldest first:",
    ...debriefTranscript(input.turns),
  ].join("\n");
}

function routeMessage(transcript: string, knownPeople: readonly KnownPerson[]): string {
  const people = knownPeople.map(({ name, company }) => `- ${name}, ${company}`);
  return [
    "Known people:",
    ...(people.length === 0 ? ["(none)"] : people),
    "",
    `Transcript: ${transcript}`,
  ].join("\n");
}

function describePerson(label: string, contact: ContactDossier): string {
  const role = contact.role === undefined ? "" : `, ${contact.role}`;
  return `${label}: ${contact.name}${role} at ${contact.company}`;
}

function draftMessage({ personA, personB, context }: DraftInput): string {
  return [
    describePerson("Person A", personA),
    describePerson("Person B", personB),
    `Reason: ${context}`,
  ].join("\n");
}

function followUpMessage({ person, asks, now, timeZone, deckUrl }: FollowUpInput): string {
  return [
    describePerson("Person", person),
    "Asks:",
    ...asks.map((ask) => `- ${ask}`),
    `Deck URL: ${deckUrl ?? "none"}`,
    `Now: ${weekdayName(now, timeZone)} ${zonedIso(now, timeZone)} (${timeZone})`,
  ].join("\n");
}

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

function briefMessage(input: BriefInput): string {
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

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (reason: string): Outcome<never> => ({ ok: false, reason });

function toolInput(response: MessagesResponse, toolName: string): Outcome<unknown> {
  const call = response.content.find(
    (block) => block.type === "tool_use" && block.name === toolName,
  );
  return call === undefined
    ? fail(`no ${toolName} tool call (stop reason ${response.stop_reason})`)
    : ok(call.input);
}

function readIntent(response: MessagesResponse, transcript: string): Outcome<Intent> {
  const call = toolInput(response, ROUTE_TOOL_NAME);
  if (!call.ok) return call;
  const input = call.value;
  const parsed = IntentSchema.safeParse(
    typeof input === "object" && input !== null ? { company: "", ...input, transcript } : input,
  );
  return parsed.success ? ok(parsed.data) : fail(`${ROUTE_TOOL_NAME} input failed the schema`);
}

function tidyAll(lines: readonly string[], maxChars: number, limit: number): string[] {
  return lines
    .map((line) => tidy(line, maxChars))
    .filter((line) => line !== "")
    .slice(0, limit);
}

const comparable = (line: string) => line.toLowerCase().replace(/[.!?\s]+$/, "");

const sourceLabel = (source: string) =>
  tidy(source.replace(/^\[(.*)\]$/, "$1"), BRIEF_TEXT_LIMITS.hook);

function readBrief(response: MessagesResponse, input: BriefInput): Outcome<BriefDraft> {
  const call = toolInput(response, BRIEF_TOOL_NAME);
  if (!call.ok) return call;
  const parsed = BriefToolInputSchema.safeParse(call.value);
  if (!parsed.success) return fail(`${BRIEF_TOOL_NAME} input failed the schema`);
  const draft = parsed.data;

  const headline = tidy(draft.person.headline, BRIEF_TEXT_LIMITS.headline);
  const opener = tidy(draft.opener, BRIEF_TEXT_LIMITS.opener);
  if (headline === "" || opener === "") return fail("no headline or opener");

  const labels = new Set(
    [input.personFinding?.finding, ...input.posts, ...input.social, ...input.web].flatMap(
      (finding) => (finding === undefined ? [] : [finding.label]),
    ),
  );
  const playbook = new Set(
    input.playbook.map((lesson) => comparable(tidy(lesson, BRIEF_TEXT_LIMITS.lessons))),
  );
  const role = tidy(draft.person.role ?? "", BRIEF_TEXT_LIMITS.headline);
  return ok({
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
  });
}

function readDebrief(response: MessagesResponse, input: DebriefInput): Outcome<DebriefDraft> {
  const call = toolInput(response, DEBRIEF_TOOL_NAME);
  if (!call.ok) return call;
  const parsed = DebriefToolInputSchema.safeParse(call.value);
  if (!parsed.success) return fail(`${DEBRIEF_TOOL_NAME} input failed the schema`);
  const draft = parsed.data;
  const recap = tidy(draft.recap, DEBRIEF_TEXT_LIMITS.recap);
  if (recap === "") return fail("no recap");
  const playbook = new Set(
    input.playbook.flatMap((line) => [comparable(line), comparable(lessonText(line))]),
  );
  return ok({
    outcome: draft.outcome,
    recap,
    wentWell: tidyAll(draft.wentWell, DEBRIEF_TEXT_LIMITS.wentWell, DEBRIEF_LIMITS.wentWell),
    improve: tidyAll(draft.improve, DEBRIEF_TEXT_LIMITS.improve, DEBRIEF_LIMITS.improve),
    commitments: draft.commitments
      .map(({ owner, text }) => ({ owner, text: tidy(text, DEBRIEF_TEXT_LIMITS.commitment) }))
      .filter((commitment) => commitment.text !== "")
      .slice(0, DEBRIEF_LIMITS.commitments),
    nextStep: tidy(draft.nextStep, DEBRIEF_TEXT_LIMITS.nextStep),
    // A lesson stays in the playbook, so one that does not fit whole is dropped, never cut.
    lessons: draft.lessons
      .map((lesson) => tidy(lesson, Number.MAX_SAFE_INTEGER))
      .filter(
        (lesson) =>
          lesson !== "" &&
          lesson.length <= DEBRIEF_TEXT_LIMITS.lesson &&
          !playbook.has(comparable(lesson)),
      )
      .slice(0, DEBRIEF_LIMITS.lessons),
  });
}

function readText(response: MessagesResponse, maxChars: number): Outcome<string> {
  if (response.stop_reason !== "end_turn") return fail(`stop reason ${response.stop_reason}`);
  const text = tidy(
    response.content
      .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
      .join(" "),
    maxChars,
  );
  return text === "" ? fail("no text") : ok(text);
}

function readCue(response: MessagesResponse): Outcome<CueDraft | null> {
  if (response.stop_reason !== "end_turn") return fail(`stop reason ${response.stop_reason}`);
  const text = response.content
    .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
    .join("\n");
  const parsed = parseCueLine(text);
  if (parsed === null) return fail("unparseable answer");
  return ok(parsed.type === "none" ? null : parsed.cue);
}

function readFollowUp(response: MessagesResponse, now: Date): Outcome<FollowUpDraft> {
  const call = toolInput(response, FOLLOW_UP_TOOL_NAME);
  if (!call.ok) return call;
  const parsed = FollowUpToolInputSchema.safeParse(call.value);
  if (!parsed.success) return fail(`${FOLLOW_UP_TOOL_NAME} input failed the schema`);
  const message = tidy(parsed.data.message, FOLLOW_UP_MESSAGE_MAX_CHARS);
  const note = tidy(parsed.data.note, FOLLOW_UP_NOTE_MAX_CHARS);
  if (message === "" || note === "") return fail("no message or note");
  const meeting = parsed.data.meeting ?? null;
  if (meeting !== null) {
    const start = Date.parse(meeting.startIso);
    if (Date.parse(meeting.endIso) <= start) return fail("meeting ends before it starts");
    if (start <= now.getTime()) return fail("meeting starts in the past");
  }
  return ok({ message, note, meeting });
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const status = "status" in error && typeof error.status === "number" ? ` ${error.status}` : "";
  return `${error.constructor.name}${status}`;
}

export function createClaudeLlm(options: ClaudeLlmOptions): LlmPort {
  const {
    client,
    model,
    briefModel,
    fallback,
    timeoutMs: defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
    followUpTimeoutMs = DEFAULT_FOLLOW_UP_TIMEOUT_MS,
    briefTimeoutMs = DEFAULT_BRIEF_TIMEOUT_MS,
    cueTimeoutMs = DEFAULT_CUE_TIMEOUT_MS,
    debriefTimeoutMs = DEFAULT_DEBRIEF_TIMEOUT_MS,
  } = options;

  async function attempt<T>(
    request: MessagesRequest,
    read: (response: MessagesResponse) => Outcome<T>,
    timeoutMs: number,
  ): Promise<Outcome<T>> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<Outcome<T>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(fail(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    const answered = client.messages
      .create(request, { signal: controller.signal })
      .then(read, (error: unknown) => fail(`request failed: ${describeError(error)}`));
    const outcome = await Promise.race([answered, timedOut]);
    clearTimeout(timer);
    return outcome;
  }

  async function guarded<T>(
    method: Method,
    request: MessagesRequest,
    read: (response: MessagesResponse) => Outcome<T>,
    useFallback: () => Promise<T>,
    timeoutMs = defaultTimeoutMs,
  ): Promise<T> {
    const outcome = await attempt(request, read, timeoutMs);
    if (outcome.ok) return outcome.value;
    console.warn(`[relay] llm ${method} fell back to rules: ${outcome.reason}`);
    return useFallback();
  }

  function draftRequest(system: string, input: DraftInput): MessagesRequest {
    return {
      model,
      max_tokens: DRAFT_MAX_TOKENS,
      output_config: { effort: "low" },
      system,
      messages: [{ role: "user", content: draftMessage(input) }],
    };
  }

  return {
    async routeIntent(input) {
      const { transcript, knownPeople } = input;
      if (transcript.trim() === "") return { kind: "UNKNOWN", transcript: "" };
      return guarded(
        "routeIntent",
        {
          model,
          max_tokens: ROUTE_MAX_TOKENS,
          output_config: { effort: "low" },
          system: ROUTE_SYSTEM,
          tools: [ROUTE_TOOL],
          messages: [{ role: "user", content: routeMessage(transcript, knownPeople) }],
        },
        (response) => readIntent(response, transcript),
        () => fallback.routeIntent(input),
      );
    },

    async draftOptIn(input) {
      return guarded(
        "draftOptIn",
        draftRequest(OPT_IN_SYSTEM, input),
        (response) => readText(response, OPT_IN_MAX_CHARS),
        () => fallback.draftOptIn(input),
      );
    },

    async draftIntro(input) {
      return guarded(
        "draftIntro",
        draftRequest(INTRO_SYSTEM, input),
        (response) => readText(response, INTRO_MAX_CHARS),
        () => fallback.draftIntro(input),
      );
    },

    async planFollowUp(input) {
      return guarded(
        "planFollowUp",
        {
          model,
          max_tokens: FOLLOW_UP_MAX_TOKENS,
          output_config: { effort: "low" },
          system: FOLLOW_UP_SYSTEM,
          tools: [FOLLOW_UP_TOOL],
          messages: [{ role: "user", content: followUpMessage(input) }],
        },
        (response) => readFollowUp(response, input.now),
        () => fallback.planFollowUp(input),
        followUpTimeoutMs,
      );
    },

    async writeBrief(input) {
      return guarded(
        "writeBrief",
        {
          model: briefModel,
          max_tokens: BRIEF_MAX_TOKENS,
          output_config: { effort: "low" },
          system: BRIEF_SYSTEM,
          tools: [BRIEF_TOOL],
          messages: [{ role: "user", content: briefMessage(input) }],
        },
        (response) => readBrief(response, input),
        () => fallback.writeBrief(input),
        briefTimeoutMs,
      );
    },

    // A cue that fails is no cue: an old one would arrive too late to use.
    async cue(input) {
      const outcome = await attempt(
        {
          model,
          max_tokens: CUE_MAX_TOKENS,
          output_config: { effort: "low" },
          system: CUE_SYSTEM,
          messages: [{ role: "user", content: cueUserMessage(input) }],
        },
        readCue,
        cueTimeoutMs,
      );
      if (outcome.ok) return outcome.value;
      console.warn(`[relay] llm cue failed: ${outcome.reason}`);
      return null;
    },

    async debrief(input) {
      return guarded(
        "debrief",
        {
          model: briefModel,
          max_tokens: DEBRIEF_MAX_TOKENS,
          output_config: { effort: "low" },
          system: DEBRIEF_SYSTEM,
          tools: [DEBRIEF_TOOL],
          messages: [{ role: "user", content: debriefMessage(input) }],
        },
        (response) => readDebrief(response, input),
        () => fallback.debrief(input),
        debriefTimeoutMs,
      );
    },
  };
}
