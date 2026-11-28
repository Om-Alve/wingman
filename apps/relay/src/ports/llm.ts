import type { IfAsked, Intent } from "@backchannel/shared";
import {
  type BriefDraft,
  type BriefInput,
  prepareAnswersByRules,
  writeBriefByRules,
} from "../briefs/draft";
import { type DebriefDraft, type DebriefInput, debriefByRules } from "../debrief/draft";
import { type CueAnswer, type CueInput, cueByRules } from "./cue";

export type KnownPerson = { name: string; company: string };

export type RouteIntentInput = { transcript: string; knownPeople: KnownPerson[] };

export interface LlmPort {
  routeIntent(input: RouteIntentInput): Promise<Intent>;
  writeBrief(input: BriefInput): Promise<BriefDraft>;
  // The questions the person is likely to ask, each with a line to say back, written beside the
  // brief. Empty when the model failed.
  prepareAnswers(input: BriefInput): Promise<IfAsked[]>;
  // Who spoke the newest turn, and the cue if one would help. Null when the model failed.
  cue(input: CueInput): Promise<CueAnswer | null>;
  // Opens the cue model's connections before the first cue needs one. Never fails. Absent when
  // there is no connection to open.
  warmCue?(): void;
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

const GOAL_OPENER = String.raw`(?:i want|i['’]d like|i would like|i need|i['’]m trying to|i am trying to|my goal is|goal is|help me|prepare me)\b`;
const BRIEF_WITH_COMPANY = new RegExp(
  String.raw`^(.+?)\s+(?:from|at|of)\s+(.+?)[,.;:]?\s+(${GOAL_OPENER}.*)$`,
  "i",
);
const BRIEF_WITHOUT_COMPANY = new RegExp(String.raw`^(.+?)[,.;:]\s*(${GOAL_OPENER}.*)$`, "i");
const GOAL_LEAD =
  /^(?:(?:i want|i['’]d like|i would like|i need|i['’]m trying|i am trying|my goal is|goal is|help me)(?:\s+to\b)?|prepare me(?:\s+(?:to|for)\b)?)\s*/i;

function cleanTranscript(transcript: string): string {
  return transcript.trim().replace(/[.?!]$/, "");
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
  return routeBrief(text) ?? routePerson(text) ?? { kind: "UNKNOWN", transcript: text };
}

export function createRuleBasedLlm(): LlmPort {
  return {
    async routeIntent({ transcript }) {
      return routeByRules(transcript);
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
