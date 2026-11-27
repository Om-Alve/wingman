import type { ContactDossier, IfAsked, Intent } from "@backchannel/shared";
import {
  type BriefDraft,
  type BriefInput,
  prepareAnswersByRules,
  writeBriefByRules,
} from "../briefs/draft";
import { type DebriefDraft, type DebriefInput, debriefByRules } from "../debrief/draft";
import {
  addDays,
  type LocalDate,
  localDate,
  type WallTime,
  weekdayOf,
  zonedInstant,
  zonedIso,
} from "../time-zone";
import { type CueAnswer, type CueInput, cueByRules } from "./cue";

export type KnownPerson = { name: string; company: string };

export type RouteIntentInput = { transcript: string; knownPeople: KnownPerson[] };

export type FollowUpInput = {
  person: ContactDossier;
  asks: string[];
  now: Date;
  timeZone: string;
  deckUrl: string | null;
};

export type FollowUpMeeting = { title: string; startIso: string; endIso: string };

export type FollowUpDraft = { message: string; note: string; meeting: FollowUpMeeting | null };

export interface LlmPort {
  routeIntent(input: RouteIntentInput): Promise<Intent>;
  planFollowUp(input: FollowUpInput): Promise<FollowUpDraft>;
  writeBrief(input: BriefInput): Promise<BriefDraft>;
  // The questions the person is likely to ask, each with a line to say back, written beside the
  // brief. Empty when the model failed.
  prepareAnswers(input: BriefInput): Promise<IfAsked[]>;
  // Who spoke the newest turn, and the cue if one would help. Null when the model failed.
  cue(input: CueInput): Promise<CueAnswer | null>;
  debrief(input: DebriefInput): Promise<DebriefDraft>;
}

const PERSON_PREFIX = /^(?:check|look up|lookup|who is|find|brief me on)\s+/i;
const PERSON_AT_COMPANY = /^(.+?)\s+(?:from|at|of)\s+(.+)$/i;
// Without a company, only capitalized words or a handle read as a name, so stray speech stays
// UNKNOWN.
const NAME_WORD = /^(?:\p{Lu}[\p{L}'’.-]*|@\w+)$/u;

// A separator only ends the person's name when the name before it is this short.
const MAX_NAME_WORDS = 3;
const MAX_COMPANY_WORDS = 4;

type FollowUpLead = { prefix: RegExp; separator: RegExp | null };

const FOLLOW_UP_LEADS: readonly FollowUpLead[] = [
  { prefix: /^follow up with\s+/i, separator: /[,:]/ },
  { prefix: /^great (?:chat|meeting|talking) with\s+/i, separator: /[,.]/ },
  { prefix: /^send\s+/i, separator: null },
  { prefix: /^tell\s+/i, separator: null },
];

const ASK_SEPARATOR = /\s+and\s+|,\s*then\s+/i;

const GOAL_OPENER = String.raw`(?:i want|i['’]d like|i would like|i need|i['’]m trying to|i am trying to|my goal is|goal is|help me|prepare me)\b`;
const BRIEF_WITH_COMPANY = new RegExp(
  String.raw`^(.+?)\s+(?:from|at|of)\s+(.+?)[,.;:]?\s+(${GOAL_OPENER}.*)$`,
  "i",
);
const BRIEF_WITHOUT_COMPANY = new RegExp(String.raw`^(.+?)[,.;:]\s*(${GOAL_OPENER}.*)$`, "i");
const GOAL_LEAD =
  /^(?:(?:i want|i['’]d like|i would like|i need|i['’]m trying|i am trying|my goal is|goal is|help me)(?:\s+to\b)?|prepare me(?:\s+(?:to|for)\b)?)\s*/i;

const MEETING_MINUTES = 30;
const LAST_AFTERNOON_HOUR = 7;

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const DAY_WORDS = [...WEEKDAYS, "today", "tomorrow"] as const;

type DayWord = (typeof DAY_WORDS)[number];

const DAY_PATTERN = new RegExp(`\\b(${DAY_WORDS.join("|")})\\b`, "i");
const TIME_PATTERN = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const DECK_PATTERN = /\bdeck\b/i;
const COFFEE_PATTERN = /\bcoffee\b/i;
const MEETING_PATTERN =
  /\b(?:suggest|propose|book|schedule|arrange|coffee|call|meeting|lunch|dinner|drinks|breakfast)\b/i;
const MEETING_VERB = /^(?:suggest|propose|book|schedule|arrange|set up)\s+/i;

export function firstName(contact: ContactDossier): string {
  return contact.name.split(/\s+/)[0] ?? contact.name;
}

function cleanTranscript(transcript: string): string {
  return transcript.trim().replace(/[.?!]$/, "");
}

function splitPerson(
  remainder: string,
  separator: RegExp | null,
): { person: string; rest: string } {
  const cut = separator === null ? -1 : remainder.search(separator);
  const named = cut < 0 ? "" : remainder.slice(0, cut).trim();
  if (named !== "" && named.split(/\s+/).length <= MAX_NAME_WORDS) {
    return { person: named, rest: remainder.slice(cut + 1).trim() };
  }
  const [first = "", ...rest] = remainder.split(/\s+/);
  return { person: first.replace(/[,:.]$/, ""), rest: rest.join(" ") };
}

const wordCount = (text: string) => text.split(/\s+/).length;

const trimmed = (text: string) => text.trim().replace(/[,.;:]+$/, "");

function personBrief(person: string, company: string): Intent | null {
  const name = trimmed(person);
  if (name === "" || wordCount(name) > MAX_NAME_WORDS) return null;
  return { kind: "BRIEF", person: name, company: trimmed(company), goal: "" };
}

function routePerson(text: string): Intent | null {
  const named = text.replace(PERSON_PREFIX, "");
  const atCompany = PERSON_AT_COMPANY.exec(named);
  if (atCompany !== null) {
    const [, person = "", company = ""] = atCompany;
    return wordCount(company) <= MAX_COMPANY_WORDS ? personBrief(person, company) : null;
  }
  return named.split(/\s+/).every((word) => NAME_WORD.test(word)) ? personBrief(named, "") : null;
}

function routeFollowUp(text: string): Intent | null {
  for (const { prefix, separator } of FOLLOW_UP_LEADS) {
    const lead = prefix.exec(text);
    if (lead === null) continue;
    const { person, rest } = splitPerson(text.slice(lead[0].length).trim(), separator);
    if (person === "") continue;
    const asks = rest
      .split(ASK_SEPARATOR)
      .map((ask) => ask.trim())
      .filter((ask) => ask !== "");
    return asks.length === 0 ? personBrief(person, "") : { kind: "FOLLOW_UP", person, asks };
  }
  return null;
}

function briefOf(person: string, company: string, clause: string): Intent | null {
  const name = person.trim().replace(/[,.;:]+$/, "");
  const goal = clause.replace(GOAL_LEAD, "").trim();
  if (name === "" || goal === "") return null;
  return { kind: "BRIEF", person: name, company: company.trim(), goal };
}

function routeBrief(text: string): Intent | null {
  const withCompany = BRIEF_WITH_COMPANY.exec(text);
  if (withCompany !== null) {
    const [, person = "", company = "", clause = ""] = withCompany;
    return briefOf(person, company, clause);
  }
  const withoutCompany = BRIEF_WITHOUT_COMPANY.exec(text);
  if (withoutCompany !== null) {
    const [, person = "", clause = ""] = withoutCompany;
    return briefOf(person, "", clause);
  }
  return null;
}

function routeByRules(transcript: string): Intent {
  const text = cleanTranscript(transcript);
  if (text === "") return { kind: "UNKNOWN", transcript: text };
  return (
    routeFollowUp(text) ??
    routeBrief(text) ??
    routePerson(text) ?? { kind: "UNKNOWN", transcript: text }
  );
}

function hourOf(rawHour: number, meridiem: string | undefined): number | null {
  if (meridiem === undefined) {
    if (rawHour > 23) return null;
    return rawHour >= 1 && rawHour <= LAST_AFTERNOON_HOUR ? rawHour + 12 : rawHour;
  }
  if (rawHour < 1 || rawHour > 12) return null;
  return meridiem.toLowerCase() === "pm" ? (rawHour % 12) + 12 : rawHour % 12;
}

function parseWhen(ask: string): { day: DayWord; time: WallTime } | null {
  const named = DAY_PATTERN.exec(ask)?.[1]?.toLowerCase();
  const day = DAY_WORDS.find((word) => word === named);
  const time = TIME_PATTERN.exec(ask);
  if (day === undefined || time === null) return null;
  const [, rawHour = "", rawMinute = "0", meridiem] = time;
  const hour = hourOf(Number(rawHour), meridiem);
  const minute = Number(rawMinute);
  if (hour === null || minute > 59) return null;
  return { day, time: { hour, minute } };
}

function candidateDates(day: DayWord, today: LocalDate): LocalDate[] {
  if (day === "today") return [today];
  if (day === "tomorrow") return [addDays(today, 1)];
  const weekday = WEEKDAYS.indexOf(day);
  return Array.from({ length: WEEKDAYS.length + 1 }, (_, offset) => addDays(today, offset)).filter(
    (date) => weekdayOf(date) === weekday,
  );
}

function meetingFor(ask: string, { person, now, timeZone }: FollowUpInput): FollowUpMeeting | null {
  const when = parseWhen(ask);
  if (when === null) return null;
  const start = candidateDates(when.day, localDate(now, timeZone))
    .map((date) => zonedInstant(date, when.time, timeZone))
    .find((instant) => instant.getTime() > now.getTime());
  if (start === undefined) return null;
  const end = new Date(start.getTime() + MEETING_MINUTES * 60_000);
  const name = firstName(person);
  return {
    title: COFFEE_PATTERN.test(ask) ? `Coffee with ${name}` : `Meet ${name}`,
    startIso: zonedIso(start, timeZone),
    endIso: zonedIso(end, timeZone),
  };
}

function asSentence(ask: string): string {
  const capitalized = ask.charAt(0).toUpperCase() + ask.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

function followUpSentence(ask: string, deckUrl: string | null): string {
  if (deckUrl !== null && DECK_PATTERN.test(ask)) return `Here is our deck: ${deckUrl}`;
  if (MEETING_PATTERN.test(ask) || parseWhen(ask) !== null) {
    return `Are you free for ${ask.replace(MEETING_VERB, "")}?`;
  }
  return asSentence(ask);
}

function planFollowUpByRules(input: FollowUpInput): FollowUpDraft {
  const { person, asks, deckUrl } = input;
  const scheduling = asks.find((ask) => parseWhen(ask) !== null);
  return {
    message: [
      `Great meeting you, ${firstName(person)}.`,
      ...asks.map((ask) => followUpSentence(ask, deckUrl)),
    ].join(" "),
    note: asks.join("; "),
    meeting: scheduling === undefined ? null : meetingFor(scheduling, input),
  };
}

export function createRuleBasedLlm(): LlmPort {
  return {
    async routeIntent({ transcript }) {
      return routeByRules(transcript);
    },
    async planFollowUp(input) {
      return planFollowUpByRules(input);
    },
    async writeBrief(input) {
      return writeBriefByRules(input);
    },
    async prepareAnswers(input) {
      return prepareAnswersByRules(input);
    },
    async cue(input) {
      return cueByRules(input);
    },
    async debrief(input) {
      return debriefByRules(input);
    },
  };
}
