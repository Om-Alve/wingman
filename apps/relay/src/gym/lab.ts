import type { Brief } from "@backchannel/shared";
import { type EarlierLine, repeatOf } from "../live/cues";
import { EMPTY_LEDGER, extractLedgerUpdate, formatLedgerContext } from "../live/memory-ledger";
import type { CueDraft, CueInput, CueTurn } from "../ports/cue";
import type { TurnKind } from "../ports/decider";
import { turnRecordsOf } from "./fixtures";
import type { FrozenConversation, Need } from "./replay";
import { type ConversationRecord, type CueRecord, type RunDeps, wearerOf } from "./run";
import type { Scenario } from "./scenario";
import { ASKING_KINDS } from "./score";
import { timeCue } from "./tracking";

// The lab asks the cue writer alone, with no clock: at every frozen turn of theirs that the
// score counts as needing a line, it makes the request the live coach makes while the decider
// decides, and every cue counts as on the lens when the turn ended. There is no decider, no
// prepared answer, and no late cue, so the score is what the writer's lines are worth when all
// around it works. The live coach builds its request inside the live service; this one follows
// it and can drift from it.

const KINDS: Record<Need["kind"], TurnKind> = {
  question_to_wearer: "question",
  objection: "objection",
  opening_for_the_ask: "opening",
  statement: "statement",
  closing: "closing",
};

const needsLine = (need: Need | null): need is Need =>
  need !== null && (need.cueNeeded || ASKING_KINDS.has(need.kind));

export type LabDeps = Pick<RunDeps, "makeCue" | "calls" | "nowMs">;

export async function runLab(
  deps: LabDeps,
  scenario: Scenario,
  conversation: FrozenConversation,
  brief: Brief,
): Promise<ConversationRecord> {
  const started = deps.nowMs();
  const write = deps.makeCue(fetch).cue;
  const wearer = wearerOf(scenario);
  const turns = turnRecordsOf(conversation).map((turn) => ({
    ...turn,
    decidedSpeaker: turn.speaker === "wearer" ? ("me" as const) : ("them" as const),
  }));
  const heard: CueTurn[] = [];
  const cues: CueRecord[] = [];
  const asks: ConversationRecord["asks"] = [];
  let ledger = EMPTY_LEDGER;

  // One request about the newest heard turn, as the live coach words it: every line the lens
  // showed and the wearer's last two lines are lines not to repeat.
  async function ask(
    index: number,
    endedAtMs: number,
    shown: readonly CueDraft[],
    how: Pick<CueInput, "speculative" | "kind">,
    avoid: readonly string[],
  ): Promise<CueDraft | null> {
    const said = heard.filter((turn) => turn.speaker === "me").slice(-2);
    const memory = formatLedgerContext(ledger);
    const input: CueInput = {
      goal: brief.goal,
      wearer,
      brief,
      turns: [...heard],
      cues: [...shown],
      avoid: [
        ...new Set([...said.map((turn) => turn.text), ...shown.map((cue) => cue.text), ...avoid]),
      ],
      avoidAll: true,
      voiceSays: null,
      trigger: "them_spoke",
      ...(memory === "" ? {} : { ledger: memory }),
      ...how,
    };
    const askedMs = deps.nowMs();
    deps.calls.cue++;
    const answer = await write(input);
    asks.push({
      coachTurn: index,
      followsTurn: index,
      askedAtMs: endedAtMs,
      answeredAtMs: endedAtMs + Math.round(deps.nowMs() - askedMs),
      who: answer?.who ?? null,
      draft: answer?.cue ?? null,
      sent: false,
      dropped: null,
    });
    return answer?.cue ?? null;
  }

  for (const [index, turn] of conversation.turns.entries()) {
    ledger = extractLedgerUpdate(ledger, heard, brief);
    heard.push({
      speaker: turn.speaker === "wearer" ? "me" : "them",
      text: turn.segments
        .map((segment) => segment.text.trim())
        .filter((text) => text !== "")
        .join(" "),
      voice: turn.voiceId,
    });
    if (turn.speaker !== "counterpart" || !needsLine(turn.need)) continue;
    const shown = cues.map(({ kind, text }) => ({ kind, text }));
    const earlier: EarlierLine[] = [
      ...shown.map(({ text }) => ({ from: "cue" as const, text })),
      ...heard.flatMap(({ speaker, text }) =>
        speaker === "me" ? [{ from: "said" as const, text }] : [],
      ),
    ];
    // A repeat gets the one retry the live coach gives a planned line, told what it repeated.
    let draft = await ask(index, turn.endedAtMs, shown, { speculative: true }, []);
    for (const retry of [true, false]) {
      const repeat = draft === null ? null : repeatOf(draft.text, earlier);
      const last = asks.at(-1);
      if (draft === null || repeat === null || last === undefined) break;
      last.dropped = repeat.of.from === "cue" ? "repeat_cue" : "repeat_said";
      const avoid = [repeat.of.text, draft.text];
      draft = retry
        ? await ask(index, turn.endedAtMs, shown, { kind: KINDS[turn.need.kind] }, avoid)
        : null;
    }
    const sent = asks.at(-1);
    if (draft === null || sent === undefined) continue;
    sent.sent = true;
    cues.push({
      id: `${scenario.id}-${cues.length + 1}`,
      kind: draft.kind,
      text: draft.text,
      followsTurn: index,
      coachTurn: index,
      askedAtMs: sent.askedAtMs,
      answeredAtMs: sent.answeredAtMs,
      receivedAtMs: turn.endedAtMs,
      prepared: false,
      ...timeCue(turn, turn.endedAtMs),
    });
  }

  return {
    scenarioId: scenario.id,
    mode: "lab",
    policy: "frozen",
    split: false,
    degrade: "none",
    speakerCondition: conversation.speakerCondition,
    noiseLevel: conversation.noiseLevel,
    turns,
    cues,
    asks,
    decisions: [],
    noCues: [],
    cueErrors: [],
    endReason: conversation.endReason,
    wallMs: Math.round(deps.nowMs() - started),
  };
}
