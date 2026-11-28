import type { Speaker } from "@backchannel/shared";
import {
  DECIDER_AGAINST_LINE_MIN,
  DECIDER_ASK_MADE_MAX,
  DECIDER_MATCH_MIN,
  DECIDER_MATCH_SPLIT_LEAD,
  DECIDER_MATCH_SPLIT_MIN,
  DECIDER_NEED_MIN,
  DECIDER_NEED_WIDE_MIN,
  DECIDER_RISK_MIN,
  DECIDER_SPEAKER_MIN,
  type DeciderInput,
  type MatchInput,
  type QuestionMatch,
  type Side,
  type TurnDecision,
  type TurnKind,
} from "../ports/decider";
import type { Conversation } from "./conversation";

// What the live coach does with a finished turn once the decider has answered: show it as the
// wearer's, ask the cue model to write a line for the other person's turn, show theirs and stay
// quiet, stay quiet without knowing who spoke, or fall back to the combined cue call that decides
// the speaker and may write a cue. A line is a recovery when the conversation has just turned
// against the wearer. ask is the line that makes the ask, when they close before the wearer has.
// prepared sends the brief's prepared answer to the question their turn asks, with no cue call.
export type TurnPlan =
  | { type: "wearer" }
  | { type: "prepared"; index: number; probability: number; risk: boolean }
  | { type: "line"; kind: TurnKind; risk: boolean }
  | { type: "ask" }
  | { type: "quiet" }
  | { type: "quiet_unsure" }
  | { type: "fallback" };

// A prepared question the matcher is sure a turn asks, by its place in the brief.
export type PreparedMatch = { index: number; probability: number };

// When the matcher is sure the turn asks some prepared question, the likeliest one is taken
// below DECIDER_MATCH_MIN if it clearly leads the others.
function clearLeader(match: QuestionMatch, best: number, index: number): boolean {
  if (match.noneProbability === undefined) return false;
  if (1 - match.noneProbability < DECIDER_MATCH_MIN || best < DECIDER_MATCH_SPLIT_MIN) return false;
  const runnerUp = Math.max(0, ...match.probabilities.filter((_, at) => at !== index));
  return best >= runnerUp + DECIDER_MATCH_SPLIT_LEAD;
}

// The question with the highest probability, when it reaches DECIDER_MATCH_MIN or clearly leads
// a split, and its answer has not been used. A question asked again gets no second answer, and a
// less likely one is not taken in its place.
export function preparedMatch(
  match: QuestionMatch | null,
  used: ReadonlySet<number>,
): PreparedMatch | null {
  if (match === null) return null;
  const probability = Math.max(0, ...match.probabilities);
  const index = match.probabilities.indexOf(probability);
  if (index < 0 || used.has(index)) return null;
  if (probability < DECIDER_MATCH_MIN && !clearLeader(match, probability, index)) return null;
  return { index, probability };
}

// wide is the need experiment: a lower need, or a turn against the wearer, also needs a line.
function needsLine(decision: TurnDecision, wide: boolean): boolean {
  if (decision.needsLine >= DECIDER_NEED_MIN) return true;
  return (
    wide &&
    (decision.needsLine >= DECIDER_NEED_WIDE_MIN ||
      decision.turnedAgainst >= DECIDER_AGAINST_LINE_MIN)
  );
}

// A predicted question that is asked gets its answer, whatever the need for a line.
function forThem(
  decision: TurnDecision,
  askable: boolean,
  prepared: PreparedMatch | null,
  wide: boolean,
): TurnPlan {
  if (prepared !== null) {
    return { type: "prepared", ...prepared, risk: decision.turnedAgainst >= DECIDER_RISK_MIN };
  }
  if (needsLine(decision, wide)) {
    return { type: "line", kind: decision.kind, risk: decision.turnedAgainst >= DECIDER_RISK_MIN };
  }
  const unasked = askable && decision.kind === "closing" && decision.askMade < DECIDER_ASK_MADE_MAX;
  return unasked ? { type: "ask" } : { type: "quiet" };
}

// known is the side a code-decided rule or an earlier request already gave the turn. It wins
// over the decider's speaker, and the decider still says whether a line is needed. voice is the
// side the learned voice map trusts for the turn's voice id. The decider reads content alone, so
// when it names the other side, however sure, the combined cue call decides with the voice as a
// hint. Its need for a line assumes the other person spoke, so a turn that needs none is quiet
// whoever spoke it, and the combined call is not worth its two seconds. askable says the
// conversation has a goal and has not yet prompted the ask. prepared is the unused prepared
// question the turn asks, which only a turn of theirs answers. wide turns on the need experiment.
export function planTurn(
  known: Side | null,
  voice: Side | null,
  decision: TurnDecision | null,
  askable: boolean,
  prepared: PreparedMatch | null = null,
  wide = false,
): TurnPlan {
  if (known === "me") return { type: "wearer" };
  if (decision === null) return { type: "fallback" };
  if (known === "them") return forThem(decision, askable, prepared, wide);
  const sure =
    (voice === null || decision.speaker === voice) &&
    decision.speakerProbability >= DECIDER_SPEAKER_MIN;
  if (sure) {
    return decision.speaker === "me"
      ? { type: "wearer" }
      : forThem(decision, askable, prepared, wide);
  }
  return needsLine(decision, wide) ? { type: "fallback" } : { type: "quiet_unsure" };
}

export function deciderInput(
  conversation: Pick<Conversation, "wearer" | "brief" | "turns">,
  index: number,
  shown: readonly string[],
): DeciderInput {
  const { brief, turns } = conversation;
  return {
    wearer: conversation.wearer,
    goal: brief?.goal ?? "",
    other:
      brief === null
        ? null
        : { name: brief.person.name, role: brief.person.role ?? "", company: brief.person.company },
    turns: turns.slice(0, index).map(({ speaker, text }) => ({ speaker, text })),
    latest: turns[index]?.text ?? "",
    shown: [...shown],
    ask: brief === null || brief.ask === "" ? (brief?.goal ?? "") : brief.ask,
  };
}

export function matchInput(
  conversation: Pick<Conversation, "brief" | "turns">,
  index: number,
): MatchInput {
  const { brief, turns } = conversation;
  return {
    turns: turns.slice(0, index).map(({ speaker, text }) => ({ speaker, text })),
    latest: turns[index]?.text ?? "",
    prepared: [...(brief?.ifAsked ?? [])],
  };
}

const flip = (side: Side): Side => (side === "me" ? "them" : "me");

// The last resort when a conversation ends: speakers take turns, so an undecided turn takes the
// side opposite its neighbour, counted from the first decided turn. With none decided, the wearer
// is taken to have opened.
export function sidesByOrder(speakers: readonly Speaker[]): Side[] {
  const first = speakers.findIndex((speaker) => speaker !== "unknown");
  const start = Math.max(first, 0);
  const anchor = speakers[start];
  const sides: Side[] = [];
  sides[start] = anchor === "them" ? "them" : "me";
  for (let index = start - 1; index >= 0; index--) {
    sides[index] = flip(sides[index + 1] ?? "me");
  }
  for (let index = start + 1; index < speakers.length; index++) {
    const speaker = speakers[index];
    sides[index] =
      speaker === "me" || speaker === "them" ? speaker : flip(sides[index - 1] ?? "me");
  }
  return speakers.length === 0 ? [] : sides;
}
