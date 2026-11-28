import type { Brief, ContactDossier, Cue, Speaker, SpeakerRole } from "@backchannel/shared";
import type { WearerProfile } from "../ports/research";
import { majorityRole } from "./roles";

export type Turn = { speaker: Speaker; text: string; atMs: number };

export type Conversation = {
  id: string;
  uid: string;
  briefId: string | null;
  brief: Brief | null;
  wearer: WearerProfile | null;
  startedAtMs: number;
  lastActivityMs: number;
  // A turn's speaker stays unknown until the turn ends and is attributed.
  turns: Turn[];
  // The last turn is still open until a segment ends it, so the next final from the same
  // voice joins it.
  turnOpen: boolean;
  cues: Array<{ cue: Cue; atMs: number }>;
  state: "listening" | "ended";
};

// What the relay knows about a turn besides its words: the recogniser's voice id and the Even
// app's role for each of its segments. One per turn, in the same order.
export type TurnFacts = { voice: number | null; roles: SpeakerRole[] };

export type FinalSegment = {
  voice: number | null;
  role: SpeakerRole;
  text: string;
  turnEnd: boolean;
};

const HINT_LIMIT = 50;

const INTERJECTION_MAX_WORDS = 2;

// A few words from someone else in the middle of a sentence, such as "mm-hm" or "makes sense",
// interject in that turn rather than take one of their own. A question is never one.
function interjects(
  turn: Turn | undefined,
  facts: TurnFacts | undefined,
  segment: Pick<FinalSegment, "voice" | "role">,
  text: string,
): boolean {
  if (turn === undefined || facts === undefined) return false;
  const turnRole = majorityRole(facts.roles);
  const otherSpeaker =
    (facts.voice !== null && segment.voice !== null && facts.voice !== segment.voice) ||
    (turnRole !== "unknown" && segment.role !== "unknown" && turnRole !== segment.role);
  return (
    otherSpeaker &&
    !SENTENCE_END.test(turn.text) &&
    !text.includes("?") &&
    text.split(/\s+/).length <= INTERJECTION_MAX_WORDS
  );
}

// The voice's current turn with one more segment, as addFinal would join it.
export function turnSoFar(
  turns: readonly Turn[],
  facts: readonly TurnFacts[],
  turnOpen: boolean,
  voice: number | null,
  text: string,
): string {
  const last = turns.at(-1);
  const lastFacts = facts.at(-1);
  if (!turnOpen || last === undefined) return text;
  if (interjects(last, lastFacts, { voice, role: "unknown" }, text.trim())) return last.text;
  return lastFacts?.voice === voice ? `${last.text} ${text}` : text;
}

export type Added = {
  turns: Turn[];
  facts: TurnFacts[];
  turnOpen: boolean;
  // The turns this segment ended, oldest first: an open turn a new voice interrupted, and the
  // segment's own turn when it ends one. An interjection, like an empty final, adds no turn and
  // only ends the open one when it ends the utterance.
  ended: number[];
};

export function addFinal(
  turns: readonly Turn[],
  facts: readonly TurnFacts[],
  turnOpen: boolean,
  segment: FinalSegment,
  atMs: number,
): Added {
  const text = segment.text.trim();
  const last = turns.at(-1);
  const lastFacts = facts.at(-1);
  const lastIndex = turns.length - 1;
  const turnOpenAfter = !segment.turnEnd;
  if (text === "" || (turnOpen && interjects(last, lastFacts, segment, text))) {
    return {
      turns: [...turns],
      facts: [...facts],
      turnOpen: turnOpen && turnOpenAfter,
      ended: turnOpen && segment.turnEnd ? [lastIndex] : [],
    };
  }
  if (
    turnOpen &&
    last !== undefined &&
    lastFacts !== undefined &&
    lastFacts.voice === segment.voice
  ) {
    return {
      turns: [...turns.slice(0, -1), { ...last, text: `${last.text} ${text}` }],
      facts: [...facts.slice(0, -1), { ...lastFacts, roles: [...lastFacts.roles, segment.role] }],
      turnOpen: turnOpenAfter,
      ended: segment.turnEnd ? [lastIndex] : [],
    };
  }
  const index = turns.length;
  return {
    turns: [...turns, { speaker: "unknown", text, atMs }],
    facts: [...facts, { voice: segment.voice, roles: [segment.role] }],
    turnOpen: turnOpenAfter,
    ended: [...(turnOpen ? [lastIndex] : []), ...(segment.turnEnd ? [index] : [])],
  };
}

// How many turns have ended: all of them, or all but the open last one.
export function endedTurns(conversation: Pick<Conversation, "turns" | "turnOpen">): number {
  return conversation.turnOpen ? conversation.turns.length - 1 : conversation.turns.length;
}

const PROFILE_TERMS_CHARS = 1_500;
const PROFILE_TERMS_MAX = 10;
const MIXED_CASE =
  /^[A-Za-z]*[a-z][A-Za-z]*[A-Z][A-Za-z0-9]*$|^[A-Z][A-Z0-9]*[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*$/;
const CAPITALISED = /^[A-Z][a-z]{2,}$/;
const SENTENCE_END = /[.!?:]$/;
const COMMON_CAPITALISED = new Set([
  "January",
  "February",
  "March",
  "April",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
  "The",
  "This",
  "That",
  "And",
  "But",
]);

// Names speech recognition mangles: mixed-case words such as TurboML and smolGPT first, then
// capitalised words that do not start a sentence or a line.
export function profileTerms(summary: string, wearerName: string): string[] {
  const own = new Set(wearerName.split(/\s+/));
  const mixed: string[] = [];
  const capitalised: string[] = [];
  for (const line of summary.slice(0, PROFILE_TERMS_CHARS).split("\n")) {
    const tokens = line.split(/\s+/).filter((token) => token !== "");
    tokens.forEach((raw, index) => {
      const token = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      if (token === "" || own.has(token) || COMMON_CAPITALISED.has(token)) return;
      if (MIXED_CASE.test(token)) {
        mixed.push(token);
        return;
      }
      const previous = tokens[index - 1];
      const startsSentence =
        index === 0 || (previous !== undefined && SENTENCE_END.test(previous)) || previous === "-";
      if (!startsSentence && CAPITALISED.test(token)) capitalised.push(token);
    });
  }
  return [...new Set([...mixed, ...capitalised])].slice(0, PROFILE_TERMS_MAX);
}

export function liveHints(
  brief: Brief | null,
  wearer: WearerProfile | null,
  accountName: string | null,
  contacts: readonly ContactDossier[],
): string[] {
  const name = wearer?.name ?? accountName ?? "";
  const leading = [brief?.person.name ?? "", brief?.person.company ?? "", name];
  const terms = wearer === null ? [] : profileTerms(wearer.summary, wearer.name);
  const hints = [...leading, ...terms, ...contacts.map((contact) => contact.name)]
    .map((hint) => hint.trim())
    .filter((hint) => hint !== "");
  return [...new Set(hints)].slice(0, HINT_LIMIT);
}
