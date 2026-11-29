import type { Speaker } from "@wingman/shared";
import type { Experiment } from "../config";
import type { QuestionMatch, Side, TurnDecision } from "../ports/decider";
import type { Signal } from "./attribution";
import type { Conversation } from "./conversation";
import type { CueEffect } from "./cues";
import type { TurnPlan } from "./decider";
import { NO_ROLES, type RoleCounts } from "./roles";

// What happened over a conversation, logged when it ends. Counts only, never text.
export type Tally = {
  decidedBy: Record<Signal, number>;
  sent: number;
  empty: number;
  noCue: number;
  // Repeats of an earlier cue, stale, and not theirs.
  dropped: { repeat: number; stale: number; not_them: number };
  retried: number;
  planned: Record<TurnPlan["type"], number>;
  // Segments the Even app left untagged, by what the wearer's voiceprint said of each, how many
  // it could not compare, and how alike the wearer's voice each undecided one it compared was.
  voiceprint: RoleCounts;
  notCompared: number;
  undecidedAlike: number[];
  recover: number;
  undecided: number;
  // Prepared answers sent, and those dropped on the way to the lens.
  prepared: { sent: number; dropped: number };
  // Lines written while the decider decided, and what became of them.
  speculative: { started: number; kept: number; discarded: number };
  // Planned lines dropped as repeats on a first try, their retries, and retries that gave a cue.
  avoid: { repeats: number; retries: number; cued: number };
  // Head starts on turns still being heard: started, used when the turn ended with the same
  // words, dropped because the turn went on or ended otherwise, and dropped for any other reason;
  // lines they wrote, and those used.
  preEndpoint: {
    started: number;
    reused: number;
    changed: number;
    dropped: number;
    written: number;
    used: number;
  };
};

export const EMPTY_TALLY: Tally = {
  decidedBy: { role: 0, echo: 0, model: 0, voice: 0, decider: 0, order: 0 },
  sent: 0,
  empty: 0,
  noCue: 0,
  dropped: { repeat: 0, stale: 0, not_them: 0 },
  retried: 0,
  planned: { wearer: 0, prepared: 0, line: 0, ask: 0, quiet: 0, quiet_unsure: 0, fallback: 0 },
  voiceprint: NO_ROLES,
  notCompared: 0,
  undecidedAlike: [],
  recover: 0,
  undecided: 0,
  prepared: { sent: 0, dropped: 0 },
  speculative: { started: 0, kept: 0, discarded: 0 },
  avoid: { repeats: 0, retries: 0, cued: 0 },
  preEndpoint: { started: 0, reused: 0, changed: 0, dropped: 0, written: 0, used: 0 },
};

function describeDecider({ decidedBy, planned, recover, undecided }: Tally): string {
  return [
    `; decider: wearer ${planned.wearer}, line ${planned.line} (recover ${recover}), ask now ${planned.ask}, quiet ${planned.quiet}, quiet unsure who ${planned.quiet_unsure}, fallback ${planned.fallback}`,
    `(no decision ${undecided}); turns decided by the decider ${decidedBy.decider}, by order at the end ${decidedBy.order}`,
  ].join(" ");
}

// Only a conversation with a decider, whose brief has prepared answers, says what became of them.
function describePrepared(conversation: Conversation, tally: Tally, used: number): string {
  const count = conversation.brief?.ifAsked?.length ?? 0;
  if (count === 0) return "";
  const { sent, dropped } = tally.prepared;
  return `; prepared answers ${count}: sent ${sent}, matched but dropped ${dropped}, unused ${count - used}`;
}

function describeTurns(
  conversation: Conversation,
  tally: Tally,
  roles: RoleCounts,
  withDecider: boolean,
): string {
  const said = (speaker: Speaker) =>
    conversation.turns.filter((turn) => turn.speaker === speaker).length;
  const { decidedBy, dropped } = tally;
  return [
    `${conversation.turns.length} turns (me ${said("me")}, them ${said("them")}, unknown ${said("unknown")};`,
    `decided by role ${decidedBy.role}, echo ${decidedBy.echo}, model ${decidedBy.model}, voice ${decidedBy.voice}),`,
    `cues sent ${tally.sent}, none from the model ${tally.empty}, no_cue sent ${tally.noCue},`,
    `dropped as repeats of a cue ${dropped.repeat}, as stale ${dropped.stale}, as not theirs ${dropped.not_them},`,
    `retried ${tally.retried};`,
    `audio roles self ${roles.self}, other ${roles.other}, unknown ${roles.unknown}${withDecider ? describeDecider(tally) : ""}`,
  ].join(" ");
}

// match is undefined when no match was asked for, and null when none came back.
function describeMatch(match: QuestionMatch | null | undefined): string {
  if (match === undefined) return "";
  if (match === null) return ", no match";
  const best = Math.max(0, ...match.probabilities);
  return `, match question ${match.probabilities.indexOf(best) + 1} ${best.toFixed(2)}`;
}

export function describeDecision(
  decision: TurnDecision | null,
  match: QuestionMatch | null | undefined,
  voice: Side | null,
  plan: TurnPlan,
  ms: number,
): string {
  const read =
    decision === null
      ? "no decision"
      : `${decision.speaker} ${decision.speakerProbability.toFixed(2)}, ${decision.kind}, need ${decision.needsLine.toFixed(2)}, against ${decision.turnedAgainst.toFixed(2)}, asked ${decision.askMade.toFixed(2)}`;
  return `[relay] live decider ${read}${describeMatch(match)}, voice ${voice ?? "unsure"}: ${plan.type} in ${ms} ms`;
}

// Only the experiments that are on say what they did.
function describeExperiments(on: ReadonlySet<Experiment>, tally: Tally): string {
  const { started, kept, discarded } = tally.speculative;
  const { repeats, retries, cued } = tally.avoid;
  return [
    ...(on.has("speculate")
      ? [`; speculative writes started ${started}, kept ${kept}, discarded ${discarded}`]
      : []),
    ...(on.has("avoid")
      ? [
          `; planned lines dropped as repeats on a first try ${repeats}, retried ${retries}, retries that gave a cue ${cued}`,
        ]
      : []),
  ].join("");
}

// Only a relay with voiceprints says what they made of the segments the Even app left untagged.
// Numbers only: how alike a voice is says nothing of what was said.
function describeVoiceprint({ voiceprint, notCompared, undecidedAlike }: Tally): string {
  const compared =
    undecidedAlike.length === 0
      ? ""
      : `, ${undecidedAlike.length} alike from ${Math.min(...undecidedAlike).toFixed(2)} to ${Math.max(...undecidedAlike).toFixed(2)}`;
  return `; untagged segments by voiceprint: the wearer's ${voiceprint.self}, someone else's ${voiceprint.other}, undecided ${voiceprint.unknown} (${notCompared} not compared${compared})`;
}

function describePreEndpoint({ preEndpoint }: Tally): string {
  const { started, reused, changed, dropped, written, used } = preEndpoint;
  return `; head starts before turns ended ${started}: used ${reused}, dropped as the turn went on ${changed}, dropped otherwise ${dropped}; lines written early ${written}, used ${used}`;
}

// What a finished request for a planned line did: a repeat on a first try, a retry started, or a
// retry's line sent or held for the gap.
export function countAvoid(avoid: Tally["avoid"], run: { retried: boolean }, effects: CueEffect[]) {
  for (const effect of effects) {
    if (effect.type === "drop" && effect.dropped.reason === "repeat" && !run.retried) {
      avoid.repeats += 1;
    }
    if (effect.type === "generate") avoid.retries += 1;
    if ((effect.type === "send" || effect.type === "wait") && run.retried) avoid.cued += 1;
  }
}

// What the conversation's end logs: counts only, with a part for each feature that is on.
export function describeEnd(
  conversation: Conversation,
  tally: Tally,
  roles: RoleCounts,
  on: {
    decider: boolean;
    experiments: ReadonlySet<Experiment>;
    preEndpoint: boolean;
    voiceprints: boolean;
    used: number;
  },
): string {
  return [
    describeTurns(conversation, tally, roles, on.decider),
    on.decider ? describePrepared(conversation, tally, on.used) : "",
    describeExperiments(on.experiments, tally),
    on.preEndpoint ? describePreEndpoint(tally) : "",
    on.voiceprints ? describeVoiceprint(tally) : "",
  ].join("");
}
