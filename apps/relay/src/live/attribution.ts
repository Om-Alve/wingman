import { MEMORY_CUE_MAX_WORDS, type SpeakerRole } from "@backchannel/shared";
import { cueKeyWords } from "../ports/cue";
import { contentWords, sharedWith } from "./words";

export type Side = "me" | "them";

// What decided who spoke a turn: the Even app's role tag, the turn repeating a line the lens
// showed, the cue model reading the content, the voice id's learned side, the decision model,
// or, when the conversation ends with turns still undecided, the order of turns.
export type Signal = "role" | "echo" | "model" | "voice" | "decider" | "order";

export type Decision = { speaker: Side; by: Signal };

// The cue model's reading of who spoke the newest turn.
export type Who = Side | "unsure";

export type FinishedTurn = { text: string; role: SpeakerRole; voice: number | null };

export const ECHO_SHARE = 0.6;
// Fewer content words than this is a short turn, such as "Sure." or "Good one, let me think."
export const SHORT_TURN_WORDS = 4;
// Only single-word backchannels ("Sure.", "Yeah, right.") skip the decider via a trusted voice,
// so two speakers merged onto one mic cannot swallow a short question like "Tell me about your projects?"
export const VOICE_SHORTCUT_WORDS = 2;
const QUESTION_END = /\?\s*$/;
const CUE_ECHO_KEY_WORDS = 3;
const VOTE_WINDOW = 4;
const VOTES_TO_TRUST = 2;
// Two people talking take turns, so a recogniser that has given every one of this many turns the
// same voice id, or none, has merged both voices, as one mono mic can.
export const COLLAPSED_VOICE_TURNS = 6;

// Each voice id's votes, oldest first, at most VOTE_WINDOW of them.
export type VoiceVotes = ReadonlyMap<number, readonly Side[]>;

export const NO_VOTES: VoiceVotes = new Map();

export function vote(voices: VoiceVotes, voice: number | null, side: Side): VoiceVotes {
  if (voice === null) return voices;
  const next = new Map(voices);
  next.set(voice, [...(voices.get(voice) ?? []), side].slice(-VOTE_WINDOW));
  return next;
}

// An id is trusted after two agreeing votes and no disagreeing one among its last four.
export function trustedSide(voices: VoiceVotes, voice: number | null): Side | null {
  if (voice === null) return null;
  const votes = voices.get(voice) ?? [];
  const me = votes.filter((side) => side === "me").length;
  const them = votes.length - me;
  if (me >= VOTES_TO_TRUST && them === 0) return "me";
  if (them >= VOTES_TO_TRUST && me === 0) return "them";
  return null;
}

// Whether voice ids can still tell the speakers apart, after totalTurns finished turns. voices
// holds every id the map has learned.
export function voiceMapHealthy(voices: VoiceVotes, totalTurns: number): boolean {
  return totalTurns < COLLAPSED_VOICE_TURNS || voices.size > 1;
}

// The trusted side of a voice id, or none once the recogniser has merged both voices into one.
export function effectiveVoice(
  voices: VoiceVotes,
  voice: number | null,
  totalTurns: number,
): Side | null {
  return voiceMapHealthy(voices, totalTurns) ? trustedSide(voices, voice) : null;
}

// The wearer reading a line the lens showed, even through recognition errors, or saying a
// memory cue's point in their own sentence.
export function echoes(text: string, shown: readonly string[]): boolean {
  const words = contentWords(text);
  if (words.size < SHORT_TURN_WORDS) return false;
  return shown.some((line) => sharedWith(text, line) >= ECHO_SHARE || carriesCue(words, line));
}

// A turn carries a memory cue when it has every one of the cue's key words. A cue needs three of
// them, since a cue that answers the other person often takes two of its words from them, and
// they may well say those again.
function carriesCue(words: ReadonlySet<string>, line: string): boolean {
  if (line.split(" ").length > MEMORY_CUE_MAX_WORDS) return false;
  const keys = cueKeyWords(line);
  return keys.size >= CUE_ECHO_KEY_WORDS && [...keys].every((word) => words.has(word));
}

// What decides a finished turn before the cue model is asked, if anything does.
export function decideBeforeModel(
  turn: FinishedTurn,
  shown: readonly string[],
  voices: VoiceVotes,
): Decision | null {
  if (turn.role === "self") return { speaker: "me", by: "role" };
  if (turn.role === "other") return { speaker: "them", by: "role" };
  if (echoes(turn.text, shown)) return { speaker: "me", by: "echo" };
  const trusted = trustedSide(voices, turn.voice);
  if (
    trusted !== null &&
    !QUESTION_END.test(turn.text) &&
    contentWords(turn.text).size < VOICE_SHORTCUT_WORDS
  ) {
    return { speaker: trusted, by: "voice" };
  }
  return null;
}

// The model's answer, or the voice id's side when the model was unsure, failed, or was never
// asked about the turn.
export function decideAfterModel(
  who: Who | null,
  voice: number | null,
  voices: VoiceVotes,
): Decision | null {
  if (who === "me" || who === "them") return { speaker: who, by: "model" };
  const trusted = trustedSide(voices, voice);
  return trusted === null ? null : { speaker: trusted, by: "voice" };
}

// A decision by the content of the turn or its tag teaches the voice map. The voice map itself,
// and the order of turns, which only guesses, do not.
export function learn(voices: VoiceVotes, voice: number | null, decision: Decision): VoiceVotes {
  return decision.by === "voice" || decision.by === "order"
    ? voices
    : vote(voices, voice, decision.speaker);
}
