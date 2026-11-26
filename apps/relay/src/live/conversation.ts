import type { Brief, ContactDossier, Cue, Speaker, SpeakerRole } from "@backchannel/shared";
import type { WearerProfile } from "../ports/research";

export type SpeakerMap = { wearer: number | null };

export type Turn = { speaker: Speaker; text: string; atMs: number };

export type Conversation = {
  id: string;
  uid: string;
  briefId: string | null;
  brief: Brief | null;
  wearer: WearerProfile | null;
  startedAtMs: number;
  lastActivityMs: number;
  turns: Turn[];
  // The last turn is still open until a segment ends it, so the next final from the same
  // speaker joins it.
  turnOpen: boolean;
  cues: Array<{ cue: Cue; atMs: number }>;
  state: "listening" | "ended";
  speakerMap: SpeakerMap;
};

export const EMPTY_SPEAKER_MAP: SpeakerMap = { wearer: null };

const HINT_LIMIT = 50;

// The wearer usually speaks first, because they walk up and open. Labels can still be wrong,
// and the cue prompt says so.
export function mapSpeaker(
  map: SpeakerMap,
  id: number | null,
): { speaker: Speaker; map: SpeakerMap } {
  if (id === null) return { speaker: "unknown", map };
  if (map.wearer === null) return { speaker: "me", map: { wearer: id } };
  return { speaker: id === map.wearer ? "me" : "them", map };
}

// What decided a speaker: the Even app's role, the recogniser's voice id, or nothing.
export type Signal = "role" | "voice" | "none";

// The Even app's role for the audio outranks the diarization label when it knows. A wearer
// it recognises also names the wearer's label, so later segments it cannot place map right.
export function resolveSpeaker(
  map: SpeakerMap,
  id: number | null,
  role: SpeakerRole,
): { speaker: Speaker; map: SpeakerMap; by: Signal } {
  switch (role) {
    case "self":
      return {
        speaker: "me",
        map: map.wearer === null && id !== null ? { wearer: id } : map,
        by: "role",
      };
    case "other":
      return { speaker: "them", map, by: "role" };
    case "unknown":
      return { ...mapSpeaker(map, id), by: id === null ? "none" : "voice" };
  }
}

export type FinalSegment = { speaker: Speaker; text: string; turnEnd: boolean };

// The speaker's current turn with one more segment, as addFinal would join it.
export function turnSoFar(
  turns: readonly Turn[],
  turnOpen: boolean,
  speaker: Speaker,
  text: string,
): string {
  const last = turns.at(-1);
  return turnOpen && last !== undefined && last.speaker === speaker ? `${last.text} ${text}` : text;
}

export function addFinal(
  turns: readonly Turn[],
  turnOpen: boolean,
  segment: FinalSegment,
  atMs: number,
): { turns: Turn[]; turnOpen: boolean } {
  const text = segment.text.trim();
  const last = turns.at(-1);
  const turnOpenAfter = !segment.turnEnd;
  if (text === "") return { turns: [...turns], turnOpen: turnOpen && turnOpenAfter };
  if (turnOpen && last !== undefined && last.speaker === segment.speaker) {
    return {
      turns: [...turns.slice(0, -1), { ...last, text: `${last.text} ${text}` }],
      turnOpen: turnOpenAfter,
    };
  }
  return { turns: [...turns, { speaker: segment.speaker, text, atMs }], turnOpen: turnOpenAfter };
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
