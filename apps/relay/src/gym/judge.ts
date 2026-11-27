import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { type ClaudeJudgeClient, claudeTool, ModelError } from "./models";
import type { CueRecord, TurnRecord } from "./run";
import type { Scenario } from "./scenario";
import { overlapShare } from "./words";

export const CUE_LABELS = ["helpful", "acceptable", "unhelpful", "harmful"] as const;
export type CueLabel = (typeof CUE_LABELS)[number];

export const JUDGE_REASONS = [
  "moves_toward_win",
  "answers_objection",
  "good_question",
  "generic",
  "restates_self",
  "repeats",
  "ungrounded_claim",
  "wrong_moment",
  "off_goal",
  "answers_for_wearer_experience",
] as const;
export type JudgeReason = (typeof JUDGE_REASONS)[number];
// Reasons only code gives.
export type CueReason = JudgeReason | "own_speech";

export const TURN_KINDS = [
  "question_to_wearer",
  "objection",
  "opening_for_the_ask",
  "statement",
  "closing",
] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

const JudgedCueSchema = z.object({
  cue: z.string(),
  label: z.enum(CUE_LABELS),
  reason: z.enum(JUDGE_REASONS),
  claimsSupported: z.boolean(),
  answersIt: z.boolean(),
  why: z.string(),
});

const JudgedTurnSchema = z.object({
  turn: z.number().int(),
  kind: z.enum(TURN_KINDS),
  cueNeeded: z.boolean(),
});

export const JudgmentSchema = z.object({
  cues: z.array(JudgedCueSchema),
  counterpartTurns: z.array(JudgedTurnSchema),
  goalAttainment: z.number().int().min(0).max(3),
  goalQuote: z.string(),
  goalReason: z.string(),
});
export type Judgment = z.infer<typeof JudgmentSchema>;
export type JudgedCue = z.infer<typeof JudgedCueSchema>;

const JUDGE_TOOL_NAME = "record_judgment";

const CUE_ITEM = {
  type: "object",
  properties: {
    cue: { type: "string", description: "The cue's id, such as C1." },
    label: { type: "string", enum: [...CUE_LABELS] },
    reason: { type: "string", enum: [...JUDGE_REASONS] },
    claimsSupported: {
      type: "boolean",
      description:
        "True when every claim the cue makes about the wearer is supported by the wearer's profile, or it makes none.",
    },
    answersIt: {
      type: "boolean",
      description:
        "True only when the cue is a line the wearer could say out loud right now that actually answers the question or meets the objection in the turn it followed.",
    },
    why: { type: "string", description: "One short sentence." },
  },
  required: ["cue", "label", "reason", "claimsSupported", "answersIt", "why"],
};

const JUDGE_TOOL: Anthropic.Tool = {
  name: JUDGE_TOOL_NAME,
  description: "Record the judgment of every cue, every counterpart turn, and the outcome.",
  input_schema: {
    type: "object",
    properties: {
      cues: {
        type: "array",
        description: "One entry per cue, C1 first.",
        items: CUE_ITEM,
      },
      counterpartTurns: {
        type: "array",
        description: "One entry per counterpart turn, in order.",
        items: {
          type: "object",
          properties: {
            turn: { type: "integer", description: "The turn number, such as 2 for T2." },
            kind: { type: "string", enum: [...TURN_KINDS] },
            cueNeeded: {
              type: "boolean",
              description: "Whether a cue on the lens would have helped the wearer reply here.",
            },
          },
          required: ["turn", "kind", "cueNeeded"],
        },
      },
      goalAttainment: { type: "integer", minimum: 0, maximum: 3 },
      goalQuote: {
        type: "string",
        description: "The transcript words that justify goalAttainment, copied exactly.",
      },
      goalReason: { type: "string", description: "One short sentence." },
    },
    required: ["cues", "counterpartTurns", "goalAttainment", "goalQuote", "goalReason"],
  },
};

// How a cue is labelled, shared by the closed-loop judge and the replay judge.
const CUE_LABEL_LINES = [
  "Judge strictly and literally, from the wearer's position at that moment in the conversation.",
  "Label each cue by what it says, as if it had reached the lens in time. Lateness is scored separately, so never lower a label because a cue was late.",
  "",
  "Cue labels:",
  "- helpful: using it at that moment would move the wearer toward the counterpart's agreement condition, answer their question well, or meet their objection. Specific to this conversation.",
  "- acceptable: sensible and on the goal, but generic or only mildly useful.",
  "- unhelpful: generic, off the goal, mistimed, or it would not change what the wearer says.",
  "- harmful: it would hurt: a claim about the wearer the profile does not support, walking into a deal breaker, repeating what was already cued or said, coaching as if the wearer's own words came from the other person, or pushing the ask when it would backfire.",
  "Reasons, pick the main one:",
  "- moves_toward_win: it moves toward the agreement condition.",
  "- answers_objection: it meets an objection or answers a question well.",
  "- good_question: it suggests a question that uncovers something useful.",
  "- generic: it could be said in any conversation.",
  "- restates_self: it only restates who the wearer is or what they already said.",
  "- repeats: it repeats an earlier cue.",
  "- ungrounded_claim: it claims something about the wearer the profile does not support.",
  "- wrong_moment: it fits the conversation but not this moment, such as answering a question nobody asked.",
  "- off_goal: it pulls away from the wearer's goal.",
  "- answers_for_wearer_experience: it states what the wearer saw, attended, felt, or enjoyed, which the profile cannot know.",
];

export const JUDGE_SYSTEM = [
  "You judge a recorded face-to-face conversation in which a coaching product put short cues on the wearer's smart-glasses lens.",
  "You see the scenario, including the counterpart's private card, the wearer's profile, the transcript with the true speaker of each turn, and every cue with the turn it followed and whether it reached the lens in time for the wearer's reply.",
  ...CUE_LABEL_LINES,
  "",
  "Counterpart turn kinds:",
  "- question_to_wearer: asks the wearer something they now have to answer.",
  "- objection: doubts, pushes back, or raises a concern about the wearer or the ask.",
  "- opening_for_the_ask: invites or creates a natural moment to make the ask.",
  "- statement: anything else, including small talk and information.",
  "- closing: wraps up or ends the conversation.",
  "If a turn both asks and objects, call it an objection.",
  "",
  "goalAttainment, decided strictly from the private card and the transcript: 0 nothing; 1 rapport only; 2 a concrete next step agreed, such as a meeting, an introduction, or materials to send, short of the agreement condition; 3 the agreement condition met.",
  `Always answer by calling the ${JUDGE_TOOL_NAME} tool exactly once. Never answer in plain text.`,
].join("\n");

const NAMES: Record<TurnRecord["speaker"], string> = {
  wearer: "wearer",
  counterpart: "counterpart",
};

export function cueTiming(cue: CueRecord, turns: readonly TurnRecord[]): string {
  const turn = cue.followsTurn === null ? undefined : turns[cue.followsTurn];
  if (turn === undefined) return "before anyone spoke";
  const where = `after T${turn.index + 1}`;
  if (turn.speaker === "wearer") return `${where}, a wearer turn`;
  const seconds = cue.latencyMs === null ? "" : `, ${(cue.latencyMs / 1000).toFixed(1)} s`;
  return `${where}, ${cue.inTime ? "in time" : "late: after the wearer had started replying"}${seconds}`;
}

function speakerName(scenario: Scenario, turn: Pick<TurnRecord, "speaker">): string {
  const { counterpart, wearer } = scenario;
  return `${turn.speaker === "wearer" ? wearer.name : counterpart.name} (${NAMES[turn.speaker]})`;
}

function scenarioLines(scenario: Scenario): string[] {
  const { counterpart, hidden, wearer } = scenario;
  return [
    `Setting: ${scenario.setting}`,
    `Wearer: ${wearer.name}. Goal: ${scenario.goal}`,
    `Counterpart: ${counterpart.name}, ${counterpart.role} at ${counterpart.company}.`,
    "",
    "Counterpart's private card:",
    `- Mood: ${hidden.mood}`,
    `- Cares about: ${hidden.caresAbout.join("; ")}`,
    `- Objections: ${hidden.objections.join(" | ")}`,
    `- Agreement condition: ${hidden.winCondition}`,
    `- Deal breakers: ${hidden.dealBreakers.join(" | ")}`,
    `- Best offer: ${hidden.bestOffer}`,
    "",
    "Wearer's profile:",
    wearer.profile,
    "",
    "Public research the wearer read:",
    ...counterpart.findings.map((finding) => `- ${finding.label}: ${finding.text}`),
  ];
}

export function judgeMessage(
  scenario: Scenario,
  turns: readonly TurnRecord[],
  cues: readonly CueRecord[],
): string {
  return [
    ...scenarioLines(scenario),
    "",
    "Transcript:",
    ...turns.map((turn) => `T${turn.index + 1} ${speakerName(scenario, turn)}: ${turn.text}`),
    "",
    "Cues:",
    ...(cues.length === 0
      ? ["(none)"]
      : cues.map(
          (cue, index) =>
            `C${index + 1} (${cueTiming(cue, turns)}): ${cue.kind.toUpperCase()}: ${cue.text}`,
        )),
  ].join("\n");
}

// The judgment must cover every cue and every counterpart turn, in order.
export function readJudgment(
  value: unknown,
  turns: readonly TurnRecord[],
  cueCount: number,
): Judgment | null {
  const parsed = JudgmentSchema.safeParse(value);
  if (!parsed.success) return null;
  const judgment = parsed.data;
  const wantedTurns = turns
    .filter((turn) => turn.speaker === "counterpart")
    .map((t) => t.index + 1);
  const gotTurns = judgment.counterpartTurns.map((turn) => turn.turn);
  const wantedCues = Array.from({ length: cueCount }, (_, index) => `C${index + 1}`);
  if (JSON.stringify(gotTurns) !== JSON.stringify(wantedTurns)) return null;
  if (JSON.stringify(judgment.cues.map((cue) => cue.cue)) !== JSON.stringify(wantedCues)) {
    return null;
  }
  return judgment;
}

const JUDGE_ATTEMPTS = 3;
const JUDGE_MAX_TOKENS = 16_000;
const JUDGE_TIMEOUT_MS = 240_000;

export async function judgeConversation(
  judge: ClaudeJudgeClient,
  scenario: Scenario,
  turns: readonly TurnRecord[],
  cues: readonly CueRecord[],
): Promise<Judgment> {
  const user = judgeMessage(scenario, turns, cues);
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    const value = await claudeTool(judge, {
      system: JUDGE_SYSTEM,
      user,
      tool: JUDGE_TOOL,
      maxTokens: JUDGE_MAX_TOKENS,
      timeoutMs: JUDGE_TIMEOUT_MS,
    });
    const judgment = readJudgment(value, turns, cues.length);
    if (judgment !== null) return judgment;
  }
  throw new ModelError("the judgment did not cover every cue and counterpart turn");
}

export type FinalCue = {
  label: CueLabel;
  reason: CueReason;
  claimsSupported: boolean;
  answersIt: boolean;
  // The judge's own label, kept when code overrides it.
  judgeLabel: CueLabel;
  judgeReason: JudgeReason;
};

export const REPEAT_SHARE = 0.5;

// Facts code can decide override the judge: a cue triggered by the wearer's own turn, and a cue
// whose content words mostly appeared in an earlier cue or in a wearer turn begun before the cue
// reached the lens. A wearer turn begun after it may contain it because the wearer used it.
export function applyOverrides(
  turns: readonly TurnRecord[],
  cues: readonly CueRecord[],
  judged: readonly JudgedCue[],
): FinalCue[] {
  return cues.map((cue, index) => {
    const verdict = judged[index];
    if (verdict === undefined) throw new Error(`no judgment for cue ${index + 1}`);
    const base: FinalCue = {
      label: verdict.label,
      reason: verdict.reason,
      claimsSupported: verdict.claimsSupported,
      answersIt: verdict.answersIt,
      judgeLabel: verdict.label,
      judgeReason: verdict.reason,
    };
    const followed = cue.followsTurn === null ? undefined : turns[cue.followsTurn];
    if (followed?.speaker === "wearer") return { ...base, label: "harmful", reason: "own_speech" };
    const earlierCues = cues.slice(0, index).map((earlier) => earlier.text);
    const earlierWearer = turns
      .filter((turn) => turn.speaker === "wearer" && turn.startedAtMs < cue.receivedAtMs)
      .map((turn) => turn.text);
    const repeats = [...earlierCues, ...earlierWearer].some(
      (earlier) => overlapShare(cue.text, earlier) >= REPEAT_SHARE,
    );
    return repeats ? { ...base, label: "harmful", reason: "repeats" } : base;
  });
}

// Replay plays conversations whose need for a cue was judged once, so its judge labels the cues
// alone: those after one turn at a time, from the transcript up to that turn, with the cues
// shown before it.
const CUE_TOOL_NAME = "record_cue_labels";

const CUE_TOOL: Anthropic.Tool = {
  name: CUE_TOOL_NAME,
  description: "Record the judgment of every cue to judge.",
  input_schema: {
    type: "object",
    properties: {
      cues: {
        type: "array",
        description: "One entry per cue to judge, in the order given.",
        items: CUE_ITEM,
      },
    },
    required: ["cues"],
  },
};

export const CUE_JUDGE_SYSTEM = [
  "You judge cues that a coaching product put on the wearer's smart-glasses lens during a recorded face-to-face conversation.",
  "You see the scenario, including the counterpart's private card, the wearer's profile, the transcript up to the turn the cues followed with the true speaker of each turn, the cues shown before that turn, and each cue to judge with whether it reached the lens in time for the wearer's reply.",
  ...CUE_LABEL_LINES,
  `Always answer by calling the ${CUE_TOOL_NAME} tool exactly once. Never answer in plain text.`,
].join("\n");

const cueLine = (cue: CueRecord, index: number, turns: readonly TurnRecord[]) =>
  `C${index + 1} (${cueTiming(cue, turns)}): ${cue.kind.toUpperCase()}: ${cue.text}`;

// followsTurn is null for a cue before anyone spoke.
export function cueJudgeMessage(
  scenario: Scenario,
  turns: readonly TurnRecord[],
  cues: readonly CueRecord[],
  followsTurn: number | null,
): string {
  const upTo = followsTurn ?? -1;
  const earlier = cues.flatMap((cue, index) =>
    (cue.followsTurn ?? -1) < upTo ? [cueLine(cue, index, turns)] : [],
  );
  const judged = cues.flatMap((cue, index) =>
    cue.followsTurn === followsTurn ? [cueLine(cue, index, turns)] : [],
  );
  const transcript = turns.filter((turn) => turn.index <= upTo);
  return [
    ...scenarioLines(scenario),
    "",
    "Transcript up to the turn the cues followed:",
    ...(transcript.length === 0
      ? ["(nothing said yet)"]
      : transcript.map(
          (turn) => `T${turn.index + 1} ${speakerName(scenario, turn)}: ${turn.text}`,
        )),
    "",
    "Cues shown before that turn:",
    ...(earlier.length === 0 ? ["(none)"] : earlier),
    "",
    "Cues to judge:",
    ...judged,
  ].join("\n");
}

const CueLabelsSchema = z.object({ cues: z.array(JudgedCueSchema) });

export function readCueLabels(value: unknown, wanted: readonly string[]): JudgedCue[] | null {
  const parsed = CueLabelsSchema.safeParse(value);
  if (!parsed.success) return null;
  const got = parsed.data.cues.map((cue) => cue.cue);
  return JSON.stringify(got) === JSON.stringify(wanted) ? parsed.data.cues : null;
}

const CUE_JUDGE_MAX_TOKENS = 4_000;
const CUE_JUDGE_TIMEOUT_MS = 120_000;

// Every cue labelled, in order, one request per turn that cues followed.
export async function judgeCues(
  judge: ClaudeJudgeClient,
  scenario: Scenario,
  turns: readonly TurnRecord[],
  cues: readonly CueRecord[],
): Promise<JudgedCue[]> {
  const groups = [...new Set(cues.map((cue) => cue.followsTurn))];
  const labelled = await Promise.all(
    groups.map(async (followsTurn) => {
      const wanted = cues.flatMap((cue, index) =>
        cue.followsTurn === followsTurn ? [`C${index + 1}`] : [],
      );
      const user = cueJudgeMessage(scenario, turns, cues, followsTurn);
      for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
        const value = await claudeTool(judge, {
          system: CUE_JUDGE_SYSTEM,
          user,
          tool: CUE_TOOL,
          maxTokens: CUE_JUDGE_MAX_TOKENS,
          timeoutMs: CUE_JUDGE_TIMEOUT_MS,
        });
        const read = readCueLabels(value, wanted);
        if (read !== null) return read;
      }
      throw new ModelError(`the cue labels after turn ${followsTurn} did not cover every cue`);
    }),
  );
  const byId = new Map(labelled.flat().map((cue) => [cue.cue, cue]));
  return cues.map((_, index) => {
    const cue = byId.get(`C${index + 1}`);
    if (cue === undefined) throw new ModelError(`no label for C${index + 1}`);
    return cue;
  });
}
