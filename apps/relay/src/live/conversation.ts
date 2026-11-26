import type { Brief, ContactDossier, Cue, Speaker } from "@backchannel/shared";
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

export type FinalSegment = { speaker: Speaker; text: string; turnEnd: boolean };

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

export function liveHints(
  brief: Brief | null,
  wearerName: string | null,
  contacts: readonly ContactDossier[],
): string[] {
  const leading = [brief?.person.name ?? "", brief?.person.company ?? "", wearerName ?? ""];
  const hints = [...leading, ...contacts.map((contact) => contact.name)]
    .map((hint) => hint.trim())
    .filter((hint) => hint !== "");
  return [...new Set(hints)].slice(0, HINT_LIMIT);
}
