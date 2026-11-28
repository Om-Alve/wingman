import type { IfAsked, Speaker } from "@backchannel/shared";
import { sharedWith } from "../live/words";
import type { WearerProfile } from "./research";

export type Side = "me" | "them";

// What the other person's turn asks of the wearer, as the decider reads it.
export type TurnKind = "question" | "objection" | "opening" | "statement" | "closing";

export const TURN_KINDS: readonly TurnKind[] = [
  "question",
  "objection",
  "opening",
  "statement",
  "closing",
];

export type OtherPerson = { name: string; role: string; company: string };

// Earlier turns carry the speakers decided so far, unknown where nothing has decided yet.
export type DeciderInput = {
  wearer: WearerProfile | null;
  goal: string;
  other: OtherPerson | null;
  turns: Array<{ speaker: Speaker; text: string }>;
  latest: string;
  // Lines the lens showed the wearer most recently, oldest first.
  shown: string[];
  // What the wearer came to ask for: the brief's ask, or the goal when it has none.
  ask: string;
};

// speakerProbability is the decider's probability for the side it chose, from 0.5 to 1.
// kind reads the turn as the other person's, whoever said it. needsLine is the probability
// that the wearer needs a line to say now, turnedAgainst the probability that the conversation
// has just turned against the wearer, and askMade the probability that the wearer has already
// made the ask.
export type TurnDecision = {
  speaker: Side;
  speakerProbability: number;
  kind: TurnKind;
  needsLine: number;
  turnedAgainst: number;
  askMade: number;
};

// The brief's prepared questions with their answers, and a finished turn that may ask one.
export type MatchInput = {
  turns: Array<{ speaker: Speaker; text: string }>;
  latest: string;
  prepared: IfAsked[];
};

// The probability that the latest turn asks each prepared question, in the order given, and,
// when the matcher reports it, the probability that it asks none of them.
export type QuestionMatch = { probabilities: number[]; noneProbability?: number };

// The live coach acts on a decision whose speaker probability reaches DECIDER_SPEAKER_MIN,
// writes a line for the other person's turn when needsLine reaches DECIDER_NEED_MIN, and shows
// that line as a recovery when turnedAgainst reaches DECIDER_RISK_MIN. When the other person
// closes and askMade is below DECIDER_ASK_MADE_MAX, it prompts the wearer to make the ask. A turn
// of theirs that asks a prepared question with at least DECIDER_MATCH_MIN gets its answer.
export const DECIDER_SPEAKER_MIN = 0.9;
export const DECIDER_NEED_MIN = 0.6;
export const DECIDER_RISK_MIN = 0.5;
export const DECIDER_ASK_MADE_MAX = 0.3;
// Measured on Nov 27 with eval:decider -- --match --match-set evals/match-bank-turns.json: at 0.8
// the matcher sent 15 right answers and 1 debatable one over 24 conversations, against 11 and none
// at 0.9. The answer arrives in about 350 ms, where a written line takes 2 to 3 s and often lands
// after the wearer has started to reply.
export const DECIDER_MATCH_MIN = 0.8;
// Two prepared questions that ask much the same thing split the matcher's probability between
// them, so neither reaches DECIDER_MATCH_MIN though none is unlikely. When none is at most
// 1 - DECIDER_MATCH_MIN, the likeliest question still gets its answer if it reaches
// DECIDER_MATCH_SPLIT_MIN and leads every other question by DECIDER_MATCH_SPLIT_LEAD.
export const DECIDER_MATCH_SPLIT_MIN = 0.35;
export const DECIDER_MATCH_SPLIT_LEAD = 0.05;
// Under the need experiment, a turn of theirs also gets a line when needsLine reaches
// DECIDER_NEED_WIDE_MIN, or when turnedAgainst reaches DECIDER_AGAINST_LINE_MIN.
export const DECIDER_NEED_WIDE_MIN = 0.45;
export const DECIDER_AGAINST_LINE_MIN = 0.5;

// Null is no decision or no match: a timeout, an error, or an answer that could not be read.
// warm opens the connection before the first turn needs it, and never fails.
export type DeciderPort = {
  decide(input: DeciderInput): Promise<TurnDecision | null>;
  match(input: MatchInput): Promise<QuestionMatch | null>;
  warm(): void;
};

const QUESTION = /\?\s*$/;
const OBJECTION = /\b(but|however|not sure|concern|worried|doubt|can't|cannot|won't)\b/i;
const OPENING = /\b(what do you want|what are you looking for|how can i help|what can i do)\b/i;
const CLOSING = /\b(good luck|let's reconnect|have to go|thanks for (coming|stopping))\b/i;
const AGAINST = /\b(not a moat|not convinced|that doesn't answer|you said that already|so what)\b/i;
const ASKING = /\b(could|would|can|may) (you|i|we)\b/i;

function kindByRules(text: string): TurnKind {
  if (OPENING.test(text)) return "opening";
  if (CLOSING.test(text)) return "closing";
  if (OBJECTION.test(text)) return "objection";
  if (QUESTION.test(text)) return "question";
  return "statement";
}

// A turn asks the prepared question whose content words it shares most, when it has at least
// half of them.
function matchByWords({ latest, prepared }: MatchInput): QuestionMatch {
  const shares = prepared.map(({ question }) => sharedWith(question, latest));
  const best = Math.max(0, ...shares);
  const at = shares.indexOf(best);
  return {
    probabilities: prepared.map((_, index) => (best >= 0.5 && index === at ? 0.95 : 0)),
  };
}

// Speakers take turns, so a turn after a decided one is the other side's. With nothing decided
// before it the fake is no surer than a coin.
export function createFakeDecider(): DeciderPort {
  return {
    warm: () => undefined,
    match: async (input) => matchByWords(input),
    async decide(input) {
      const previous = [...input.turns]
        .reverse()
        .find((turn) => turn.speaker !== "unknown")?.speaker;
      const kind = kindByRules(input.latest);
      return {
        speaker: previous === "them" ? "me" : "them",
        speakerProbability: previous === undefined ? 0.5 : 0.9,
        kind,
        needsLine: kind === "statement" || kind === "closing" ? 0.2 : 0.8,
        turnedAgainst: AGAINST.test(input.latest) ? 0.9 : 0.1,
        askMade: input.turns.some((turn) => turn.speaker === "me" && ASKING.test(turn.text))
          ? 0.9
          : 0.1,
      };
    },
  };
}
