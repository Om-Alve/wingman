import type { Speaker } from "@backchannel/shared";
import {
  DECIDER_ASK_MADE_MAX,
  DECIDER_NEED_MIN,
  DECIDER_RISK_MIN,
  DECIDER_SPEAKER_MIN,
  type DeciderInput,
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
export type TurnPlan =
  | { type: "wearer" }
  | { type: "line"; kind: TurnKind; risk: boolean }
  | { type: "ask" }
  | { type: "quiet" }
  | { type: "quiet_unsure" }
  | { type: "fallback" };

function forThem(decision: TurnDecision, askable: boolean): TurnPlan {
  if (decision.needsLine >= DECIDER_NEED_MIN) {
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
// conversation has a goal and has not yet prompted the ask.
export function planTurn(
  known: Side | null,
  voice: Side | null,
  decision: TurnDecision | null,
  askable: boolean,
): TurnPlan {
  if (known === "me") return { type: "wearer" };
  if (decision === null) return { type: "fallback" };
  if (known === "them") return forThem(decision, askable);
  const sure =
    (voice === null || decision.speaker === voice) &&
    decision.speakerProbability >= DECIDER_SPEAKER_MIN;
  if (sure) return decision.speaker === "me" ? { type: "wearer" } : forThem(decision, askable);
  return decision.needsLine < DECIDER_NEED_MIN ? { type: "quiet_unsure" } : { type: "fallback" };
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
