import type { TurnPlan } from "../live/decider";
import { STT_DELAY_MS } from "./conditions";
import { CUE_LABELS, type CueReason, type FinalCue, JUDGE_REASONS, type Judgment } from "./judge";
import { MISS_REASONS, MISS_TITLES, type MissReason, missesOf } from "./misses";
import type { CallCounter } from "./models";
import type { Policy } from "./people";
import { type Random, seeded } from "./random";
import type { ConversationRecord, DeciderMode, Mode } from "./run";
import type { UseCase } from "./scenario";
import {
  ASKING_KINDS,
  BOOTSTRAP_ITERATIONS,
  bootstrapCi,
  type ConversationScore,
  mean,
  percentile,
} from "./score";

// Replay computes no goal attainment, and its turn needs are the frozen ones.
export type StoredJudgment = Omit<Judgment, "goalAttainment"> & { goalAttainment: number | null };

export type StoredConversation = ConversationRecord & {
  // Which play of its frozen conversation this is, in a replay run with repeats.
  repeat: number;
  useCase: UseCase;
  judgment: StoredJudgment | null;
  judgeError: string | null;
  final: FinalCue[] | null;
  score: ConversationScore | null;
  calls: CallCounter;
};

export type Metrics = {
  conversations: number;
  judged: number;
  headline: number | null;
  headlineCi: [number, number] | null;
  answerRate: number | null;
  answerMedianMs: number | null;
  questionTurns: number;
  goalFollows: number | null;
  goalIgnores: number | null;
  goalDiff: number | null;
  goalDiffCi: [number, number] | null;
  pairs: number;
  cues: number;
  // Prepared answers of the brief that reached the lens, and their median time from the end of
  // the turn they followed, with recognition time.
  preparedCues: number;
  preparedMedianMs: number | null;
  // Turns of theirs whose line was the opener the lens already held.
  openerCues: number;
  harmfulRate: number | null;
  ownSpeechPerConversation: number | null;
  repeatRate: number | null;
  inTimeRate: number | null;
  labelShares: Record<string, number>;
  reasonShares: Record<string, number>;
  latencyMedianMs: number | null;
  latencyP90Ms: number | null;
  // Turns whose last heard message named the right speaker, and the wrong one. The rest the
  // coach never announced a speaker for.
  speakerAccuracy: number | null;
  speakerWrong: number | null;
  cueErrors: number;
  calls: CallCounter;
  // False for a run without the ignores policy, which has no goal difference to report.
  paired: boolean;
  // Per coached conversation: cue requests, the cues they put on the lens, and decider calls.
  cueCallsPerConversation: number | null;
  shownPerConversation: number | null;
  deciderCallsPerConversation: number | null;
  cueTimeMedianMs: number | null;
  cueTimeP90Ms: number | null;
  deciderTimeMedianMs: number | null;
  deciderTimeP90Ms: number | null;
  plans: Record<TurnPlan["type"], number>;
  theirTurns: number;
  noCueTurns: number;
  // From the end of the turn, with recognition time, to its first no_cue.
  noCueMedianMs: number | null;
  neededTurns: number;
  // Points are headline points: what the headline would gain if every such turn had instead
  // got a helpful cue in time.
  misses: Record<MissReason, { turns: number; points: number }>;
};

const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

function judged(rows: readonly StoredConversation[]): StoredConversation[] {
  return rows.filter((row) => row.score !== null && row.final !== null && row.judgment !== null);
}

// The conversations the headline scores: the wearer follows the coach, or replay plays a frozen
// wearer to it.
export const scoresCoach = (row: Pick<StoredConversation, "policy">) =>
  row.policy === "follows" || row.policy === "frozen";

// The rows the headline scores, by scenario. A run with repeats, or several runs pooled, has
// more than one row per scenario, and the scenario counts once, at the mean of its rows.
export function scoredByScenario(
  rows: readonly StoredConversation[],
): Map<string, StoredConversation[]> {
  const groups = new Map<string, StoredConversation[]>();
  for (const row of rows) {
    if (!scoresCoach(row) || row.score?.coachScore == null) continue;
    groups.set(row.scenarioId, [...(groups.get(row.scenarioId) ?? []), row]);
  }
  return groups;
}

const meanScore = (rows: readonly StoredConversation[]) =>
  mean(rows.map((row) => row.score?.coachScore ?? 0)) ?? 0;

// Cue figures describe the coached conversations, the ones the headline scores.
function coached(rows: readonly StoredConversation[]): StoredConversation[] {
  const follows = rows.filter(scoresCoach);
  return follows.length > 0 ? follows : [...rows];
}

function goalsBy(rows: readonly StoredConversation[], policy: Policy): Map<string, number> {
  return new Map(
    rows.flatMap((row) => {
      const goal = row.judgment?.goalAttainment ?? null;
      return row.policy === policy && goal !== null ? [[row.scenarioId, goal] as const] : [];
    }),
  );
}

function sumCalls(rows: readonly StoredConversation[]): CallCounter {
  const total: CallCounter = { people: 0, cue: 0, decider: 0, judge: 0, generate: 0 };
  for (const row of rows) {
    for (const key of Object.keys(total) as Array<keyof CallCounter>) total[key] += row.calls[key];
  }
  return total;
}

const perConversation = (total: number, rows: readonly unknown[]) => ratio(total, rows.length);

const sumOver = (rows: readonly StoredConversation[], count: (row: StoredConversation) => number) =>
  rows.reduce((sum, row) => sum + count(row), 0);

function missTable(focus: readonly StoredConversation[]): Pick<Metrics, "neededTurns" | "misses"> {
  const misses = Object.fromEntries(
    MISS_REASONS.map((reason) => [reason, { turns: 0, points: 0 }]),
  ) as Metrics["misses"];
  const scored = focus.filter((row) => row.score?.coachScore != null);
  for (const row of scored) {
    const units = (row.score?.scoredTurns ?? 0) + (row.score?.ownSpeechCues ?? 0);
    for (const miss of missesOf(row)) {
      misses[miss.reason].turns += 1;
      misses[miss.reason].points += (100 * miss.loss) / units / scored.length;
    }
  }
  const needed = sumOver(focus, (row) => {
    const turns = row.judgment?.counterpartTurns ?? [];
    return turns.filter((turn) => turn.cueNeeded || ASKING_KINDS.has(turn.kind)).length;
  });
  return { neededTurns: needed, misses };
}

function coachingFigures(focus: readonly StoredConversation[]) {
  const asks = focus.flatMap((row) => row.asks);
  const cueTimes = asks.flatMap((ask) =>
    ask.answeredAtMs === null ? [] : [ask.answeredAtMs - ask.askedAtMs],
  );
  const decisions = focus.flatMap((row) => row.decisions);
  const deciderTimes = decisions.flatMap((record) =>
    record.answeredAtMs === null ? [] : [record.answeredAtMs - record.askedAtMs],
  );
  const plans: Record<TurnPlan["type"], number> = {
    wearer: 0,
    line: 0,
    ask: 0,
    quiet: 0,
    quiet_unsure: 0,
    prepared: 0,
    fallback: 0,
  };
  for (const record of decisions) if (record.plan !== null) plans[record.plan] += 1;
  const theirs = focus.flatMap((row) =>
    row.turns
      .filter((turn) => turn.speaker === "counterpart")
      .map((turn) => ({ turn, noCue: row.noCues.find((record) => record.turn === turn.index) })),
  );
  const noCueTimes = theirs.flatMap(({ turn, noCue }) =>
    noCue === undefined ? [] : [noCue.atMs - turn.endedAtMs + STT_DELAY_MS],
  );
  return {
    cueCallsPerConversation: perConversation(
      sumOver(focus, (row) => row.calls.cue),
      focus,
    ),
    shownPerConversation: perConversation(
      sumOver(focus, (row) => row.cues.length),
      focus,
    ),
    deciderCallsPerConversation: perConversation(
      sumOver(focus, (row) => row.calls.decider),
      focus,
    ),
    cueTimeMedianMs: percentile(cueTimes, 0.5),
    cueTimeP90Ms: percentile(cueTimes, 0.9),
    deciderTimeMedianMs: percentile(deciderTimes, 0.5),
    deciderTimeP90Ms: percentile(deciderTimes, 0.9),
    plans,
    theirTurns: theirs.length,
    noCueTurns: noCueTimes.length,
    noCueMedianMs: percentile(noCueTimes, 0.5),
  };
}

// The intervals use fixed seeds, so the same rows always give the same interval.
export function metricsOf(rows: readonly StoredConversation[]): Metrics {
  const done = judged(rows);
  const focus = coached(done);
  const scores = [...scoredByScenario(focus).values()].map(meanScore);
  const questionTurns = focus.reduce((total, row) => total + (row.score?.questionTurns ?? 0), 0);
  const answered = focus.reduce((total, row) => total + (row.score?.answeredTurns ?? 0), 0);
  const answerLatencies = focus.flatMap((row) => row.score?.answerLatenciesMs ?? []);
  const follows = goalsBy(done, "follows");
  const ignores = goalsBy(done, "ignores");
  const diffs = [...follows.entries()].flatMap(([id, goal]) => {
    const baseline = ignores.get(id);
    return baseline === undefined ? [] : [goal - baseline];
  });
  const cues = focus.flatMap((row) =>
    row.cues.map((cue, index) => ({ cue, verdict: row.final?.[index], row })),
  );
  const counted = (test: (verdict: FinalCue) => boolean) =>
    cues.filter(({ verdict }) => verdict !== undefined && test(verdict)).length;
  // Timing figures cover the cues that had to reach the lens, which the opener did not.
  const sent = cues.filter(({ cue }) => cue.opener !== true);
  const onTheirTurns = sent.filter(
    ({ cue, row }) =>
      cue.followsTurn !== null && row.turns[cue.followsTurn]?.speaker === "counterpart",
  );
  const latencies = sent.flatMap(({ cue }) => (cue.latencyMs === null ? [] : [cue.latencyMs]));
  const prepared = cues.filter(({ cue }) => cue.prepared === true);
  const turns = rows.flatMap((row) => row.turns);
  const truth = (turn: (typeof turns)[number]) => (turn.speaker === "wearer" ? "me" : "them");
  const rightSpeaker = turns.filter((turn) => turn.decidedSpeaker === truth(turn)).length;
  const wrongSpeaker = turns.filter(
    (turn) =>
      (turn.decidedSpeaker === "me" || turn.decidedSpeaker === "them") &&
      turn.decidedSpeaker !== truth(turn),
  ).length;
  const share = (keys: readonly string[], pick: (verdict: FinalCue) => string) =>
    Object.fromEntries(
      keys.map((key) => [
        key,
        ratio(
          counted((verdict) => pick(verdict) === key),
          cues.length,
        ) ?? 0,
      ]),
    );
  const reasons: readonly CueReason[] = [...JUDGE_REASONS, "own_speech"];
  return {
    conversations: rows.length,
    judged: done.length,
    headline: mean(scores),
    headlineCi: bootstrapCi(scores, seeded("headline")),
    answerRate: ratio(answered, questionTurns),
    answerMedianMs: percentile(answerLatencies, 0.5),
    questionTurns,
    goalFollows: mean([...follows.values()]),
    goalIgnores: mean([...ignores.values()]),
    goalDiff: mean(diffs),
    goalDiffCi: bootstrapCi(diffs, seeded("goal")),
    pairs: diffs.length,
    cues: cues.length,
    preparedCues: prepared.length,
    openerCues: cues.length - sent.length,
    preparedMedianMs: percentile(
      prepared.flatMap(({ cue }) => (cue.latencyMs === null ? [] : [cue.latencyMs])),
      0.5,
    ),
    harmfulRate: ratio(
      counted((verdict) => verdict.label === "harmful"),
      cues.length,
    ),
    ownSpeechPerConversation: ratio(
      counted((verdict) => verdict.reason === "own_speech"),
      focus.length,
    ),
    repeatRate: ratio(
      counted((verdict) => verdict.reason === "repeats"),
      cues.length,
    ),
    inTimeRate: ratio(onTheirTurns.filter(({ cue }) => cue.inTime).length, onTheirTurns.length),
    labelShares: share(CUE_LABELS, (verdict) => verdict.label),
    reasonShares: share(reasons, (verdict) => verdict.reason),
    latencyMedianMs: percentile(latencies, 0.5),
    latencyP90Ms: percentile(latencies, 0.9),
    speakerAccuracy: ratio(rightSpeaker, turns.length),
    speakerWrong: ratio(wrongSpeaker, turns.length),
    cueErrors: rows.reduce((total, row) => total + row.cueErrors.length, 0),
    calls: sumCalls(rows),
    paired: rows.some((row) => row.policy === "ignores"),
    ...coachingFigures(focus),
    ...missTable(focus),
  };
}

export function fmt(value: number | null, digits = 1): string {
  return value === null ? "-" : value.toFixed(digits);
}

export function pct(value: number | null): string {
  return value === null ? "-" : `${Math.round(value * 100)}%`;
}

export function ci(interval: [number, number] | null, digits = 1): string {
  return interval === null
    ? ""
    : ` [${interval[0].toFixed(digits)}, ${interval[1].toFixed(digits)}]`;
}

export function ms(value: number | null): string {
  return value === null ? "-" : `${(value / 1000).toFixed(1)} s`;
}

type Group = "useCase" | "speakerCondition" | "noiseLevel";

const GROUP_TITLES: Record<Group, string> = {
  useCase: "By use case",
  speakerCondition: "By speaker-id condition",
  noiseLevel: "By noise level",
};

// The columns that need the ignores policy are left out of a run without it.
const PAIRED_COLUMNS: ReadonlySet<string> = new Set(["goal ignores", "goal diff"]);

export const BREAKDOWN_COLUMNS: ReadonlyArray<readonly [string, (m: Metrics) => string]> = [
  ["n", (m) => String(m.conversations)],
  ["headline", (m) => fmt(m.headline)],
  ["answer rate", (m) => pct(m.answerRate)],
  ["answer median", (m) => ms(m.answerMedianMs)],
  ["goal follows", (m) => fmt(m.goalFollows, 2)],
  ["goal ignores", (m) => fmt(m.goalIgnores, 2)],
  ["goal diff", (m) => fmt(m.goalDiff, 2)],
  ["harmful", (m) => pct(m.harmfulRate)],
  ["own-speech/conv", (m) => fmt(m.ownSpeechPerConversation, 2)],
  ["repeats", (m) => pct(m.repeatRate)],
  ["in time", (m) => pct(m.inTimeRate)],
  ["latency p50", (m) => ms(m.latencyMedianMs)],
  ["latency p90", (m) => ms(m.latencyP90Ms)],
  ["right speaker", (m) => pct(m.speakerAccuracy)],
  ["cues", (m) => String(m.cues)],
];

function table(header: readonly string[], rows: ReadonlyArray<readonly string[]>): string[] {
  return [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
}

export function groupKeys(rows: readonly StoredConversation[], group: Group): string[] {
  return [...new Set(rows.map((row) => String(row[group])))].sort();
}

export function breakdown(rows: readonly StoredConversation[], group: Group): string[] {
  const paired = rows.some((row) => row.policy === "ignores");
  const columns = BREAKDOWN_COLUMNS.filter(([name]) => paired || !PAIRED_COLUMNS.has(name));
  const lines = groupKeys(rows, group).map((key) => {
    const metrics = metricsOf(rows.filter((row) => String(row[group]) === key));
    return [key, ...columns.map(([, cell]) => cell(metrics))];
  });
  return [
    `## ${GROUP_TITLES[group]}`,
    "",
    ...table([group, ...columns.map(([name]) => name)], lines),
    "",
  ];
}

export type BriefChoice = "rules" | "real";

export const BRIEF_CHOICES: readonly BriefChoice[] = ["rules", "real"];

export type RunMeta = {
  label: string;
  startedAt: string;
  commit: string;
  dirty: boolean;
  set: string;
  policies: Array<Policy | "frozen">;
  degrade: string;
  decider: DeciderMode;
  mode: Mode;
  // Which brief the coach got: the rules' brief, or the cached real one with prepared answers.
  briefs: BriefChoice;
  splitTurns: boolean;
  repeats: number;
  // The decision model's deployment when the decider is on.
  deciderModel: string | null;
  scenarios: number;
  concurrency: number;
  peopleModel: string;
  cueModel: string;
  judgeModel: string;
  wallMs: number;
  // Conversations that could not be played, with the reason.
  failed: string[];
};

export function headlineLines(metrics: Metrics, mode: Mode = "closed"): string[] {
  return [
    `- Headline (mean coachScore ${mode === "closed" ? "under follows" : "over the frozen conversations"}, -100 to 100, 0 is a silent coach): ${fmt(metrics.headline)}${ci(metrics.headlineCi)}`,
    `- Answer rate on questions and objections: ${pct(metrics.answerRate)} of ${metrics.questionTurns}, median time to suggestion ${ms(metrics.answerMedianMs)}`,
    mode !== "closed"
      ? "- Goal attainment is not computed on frozen conversations: the frozen wearer never used a cue."
      : metrics.paired
        ? `- Goal attainment: follows ${fmt(metrics.goalFollows, 2)}, ignores ${fmt(metrics.goalIgnores, 2)}, paired difference ${fmt(metrics.goalDiff, 2)}${ci(metrics.goalDiffCi, 2)} over ${metrics.pairs} pairs`
        : `- Goal attainment under follows ${fmt(metrics.goalFollows, 2)}. No ignores run, so no goal difference.`,
  ];
}

export function modeLine(
  meta: Pick<RunMeta, "mode" | "briefs" | "splitTurns" | "repeats">,
): string {
  const briefs =
    meta.briefs === "real"
      ? "real briefs with prepared answers"
      : "the rules' briefs with no prepared answers";
  const repeats =
    meta.repeats > 1 ? `, each played ${meta.repeats} times and scored at the mean` : "";
  if (meta.mode === "lab") {
    return `Lab: the cue writer alone on the frozen conversations${repeats}, every cue counted as in time, no decider and no prepared answer.`;
  }
  return meta.mode === "replay"
    ? `Replay of the frozen conversations${repeats}${meta.splitTurns ? ", with a third of them split into pieces" : ""}, ${briefs}.`
    : `Closed loop with simulated people, ${briefs}.`;
}

export function deciderLine(meta: Pick<RunMeta, "decider" | "deciderModel">): string {
  return meta.decider === "on"
    ? `Decider on (${meta.deciderModel ?? "unknown model"}).`
    : "Decider off: the cue model decides who spoke.";
}

export function callLines(metrics: Metrics): string[] {
  const { plans } = metrics;
  return [
    `- Model calls per conversation: cue model ${fmt(metrics.cueCallsPerConversation)}, of which ${fmt(metrics.shownPerConversation)} put a cue on the lens (${pct(metrics.cueCallsPerConversation === null || metrics.shownPerConversation === null ? null : ratio(metrics.shownPerConversation, metrics.cueCallsPerConversation))}); decider ${fmt(metrics.deciderCallsPerConversation)}`,
    `- Cue model time median ${ms(metrics.cueTimeMedianMs)}, 90th percentile ${ms(metrics.cueTimeP90Ms)}; decider time median ${ms(metrics.deciderTimeMedianMs)}, 90th percentile ${ms(metrics.deciderTimeP90Ms)}`,
    ...(metrics.deciderCallsPerConversation === null || metrics.deciderCallsPerConversation === 0
      ? []
      : [
          `- Decider plans: wearer ${plans.wearer}, line ${plans.line}, ask prompt ${plans.ask}, quiet ${plans.quiet}, quiet unsure who ${plans.quiet_unsure}, fallback ${plans.fallback}`,
        ]),
    `- Their turns that ended in no_cue: ${metrics.noCueTurns} of ${metrics.theirTurns}, median ${ms(metrics.noCueMedianMs)} from the end of the turn, with recognition time`,
    `- Prepared answers on the lens: ${metrics.preparedCues}, median ${ms(metrics.preparedMedianMs)} from the end of the turn, with recognition time`,
    `- Turns of theirs before the wearer spoke whose line was the opener the lens held: ${metrics.openerCues}`,
  ];
}

export function missLines(metrics: Metrics): string[] {
  const missed = MISS_REASONS.reduce((sum, reason) => sum + metrics.misses[reason].turns, 0);
  const points = MISS_REASONS.reduce((sum, reason) => sum + metrics.misses[reason].points, 0);
  return [
    `Of ${metrics.neededTurns} turns of theirs that needed a cue (the judge's need, or a question or objection), ${missed} got none in time. Points are headline points the turns would add with a helpful cue in time instead.`,
    "",
    ...table(
      ["reason", "turns", "points"],
      [
        ...MISS_REASONS.filter((reason) => metrics.misses[reason].turns > 0).map((reason) => [
          MISS_TITLES[reason],
          String(metrics.misses[reason].turns),
          fmt(metrics.misses[reason].points),
        ]),
        ["all", String(missed), fmt(points)],
      ],
    ),
  ];
}

export function summaryMarkdown(meta: RunMeta, rows: readonly StoredConversation[]): string {
  const metrics = metricsOf(rows);
  const errors = rows.filter((row) => row.judgeError !== null);
  return [
    `# Gym run ${meta.label}`,
    "",
    `Started ${meta.startedAt} on commit ${meta.commit}${meta.dirty ? " (dirty tree)" : ""}. Set ${meta.set}, ${meta.scenarios} scenarios, policies ${meta.policies.join(", ")}, degrade ${meta.degrade}, concurrency ${meta.concurrency}.`,
    `People ${meta.peopleModel}, cues ${meta.cueModel}, judge ${meta.judgeModel}. ${deciderLine(meta)} Wall time ${(meta.wallMs / 60_000).toFixed(1)} min.`,
    modeLine(meta),
    "",
    "## Headline",
    "",
    ...headlineLines(metrics, meta.mode),
    `- Harmful cues ${pct(metrics.harmfulRate)}, cues on the wearer's own speech ${fmt(metrics.ownSpeechPerConversation, 2)} per conversation, repeats ${pct(metrics.repeatRate)}, in time ${pct(metrics.inTimeRate)}`,
    `- Cue latency median ${ms(metrics.latencyMedianMs)}, 90th percentile ${ms(metrics.latencyP90Ms)}, over ${metrics.cues} cues`,
    `- Turns attributed to the right speaker: ${pct(metrics.speakerAccuracy)}, to the wrong one ${pct(metrics.speakerWrong)}, never announced ${pct(metrics.speakerAccuracy === null || metrics.speakerWrong === null ? null : 1 - metrics.speakerAccuracy - metrics.speakerWrong)}`,
    `- Conversations ${metrics.conversations}, judged ${metrics.judged}, failed to play ${meta.failed.length}. Failed cue requests and tracking problems ${metrics.cueErrors}.`,
    `- Model calls: people ${metrics.calls.people}, cue ${metrics.calls.cue}, decider ${metrics.calls.decider}, judge ${metrics.calls.judge}`,
    ...callLines(metrics),
    "",
    meta.mode !== "closed"
      ? "Cue figures cover the frozen conversations. Turn needs are the frozen labels."
      : metrics.paired
        ? "Cue figures cover the follows conversations. Goal figures pair follows with ignores by scenario."
        : "Cue figures cover the follows conversations.",
    "",
    "## Turns that needed a cue and got none in time",
    "",
    ...missLines(metrics),
    "",
    "## Cues by judge label and reason",
    "",
    ...table(
      ["label", "share"],
      Object.entries(metrics.labelShares).map(([key, value]) => [key, pct(value)]),
    ),
    "",
    ...table(
      ["reason", "share"],
      Object.entries(metrics.reasonShares).map(([key, value]) => [key, pct(value)]),
    ),
    "",
    ...breakdown(rows, "speakerCondition"),
    ...breakdown(rows, "noiseLevel"),
    ...breakdown(rows, "useCase"),
    "## Conversations",
    "",
    ...table(
      [
        "scenario",
        "policy",
        "speaker ids",
        "noise",
        "turns",
        "cues",
        "own-speech",
        "coachScore",
        "goal",
        "answered",
        "end",
      ],
      [...rows]
        .sort(
          (a, b) => a.scenarioId.localeCompare(b.scenarioId) || a.policy.localeCompare(b.policy),
        )
        .map((row) => [
          row.scenarioId,
          row.policy,
          row.speakerCondition,
          row.noiseLevel,
          String(row.turns.length),
          String(row.cues.length),
          String(row.score?.ownSpeechCues ?? "-"),
          fmt(row.score?.coachScore ?? null, 0),
          String(row.judgment?.goalAttainment ?? "-"),
          row.score === null ? "-" : `${row.score.answeredTurns}/${row.score.questionTurns}`,
          row.endReason,
        ]),
    ),
    "",
    ...(errors.length === 0
      ? []
      : [
          "## Judge failures",
          "",
          ...errors.map((row) => `- ${row.scenarioId} ${row.policy}: ${row.judgeError}`),
          "",
        ]),
    ...(meta.failed.length === 0
      ? []
      : [
          "## Conversations that failed to play",
          "",
          ...meta.failed.map((line) => `- ${line}`),
          "",
        ]),
  ].join("\n");
}

export const HISTORY_HEADER = [
  "date",
  "commit",
  "dirty",
  "label",
  "set",
  "degrade",
  "decider",
  "mode",
  "conversations",
  "headline",
  "headline_ci",
  "answer_rate",
  "answer_median_s",
  "goal_diff",
  "goal_diff_ci",
  "harmful_rate",
  "own_speech_per_conv",
  "repeat_rate",
  "in_time_rate",
  "median_latency_s",
].join("\t");

export function historyLine(meta: RunMeta, rows: readonly StoredConversation[]): string {
  const metrics = metricsOf(rows);
  const interval = (value: [number, number] | null, digits: number) =>
    value === null ? "-" : `${value[0].toFixed(digits)}..${value[1].toFixed(digits)}`;
  const seconds = (value: number | null) => (value === null ? "-" : (value / 1000).toFixed(1));
  return [
    meta.startedAt.slice(0, 10),
    meta.commit,
    meta.dirty ? "dirty" : "clean",
    meta.label,
    meta.set,
    meta.degrade,
    meta.decider,
    meta.mode,
    String(metrics.conversations),
    fmt(metrics.headline),
    interval(metrics.headlineCi, 1),
    fmt(metrics.answerRate, 2),
    seconds(metrics.answerMedianMs),
    fmt(metrics.goalDiff, 2),
    interval(metrics.goalDiffCi, 2),
    fmt(metrics.harmfulRate, 2),
    fmt(metrics.ownSpeechPerConversation, 2),
    fmt(metrics.repeatRate, 2),
    fmt(metrics.inTimeRate, 2),
    seconds(metrics.latencyMedianMs),
  ].join("\t");
}

export type RateDiff = {
  a: number | null;
  b: number | null;
  diff: number | null;
  ci: [number, number] | null;
};

export type Comparison = {
  pairs: number;
  diff: number | null;
  diffCi: [number, number] | null;
  movers: Array<{ scenarioId: string; a: number; b: number }>;
  // Pooled rates over the scenarios scored in both runs, B minus A, with intervals from
  // resampling those scenarios.
  rates: Record<"answer" | "inTime" | "harmful", RateDiff>;
};

type Counted = { part: number; whole: number };

const RATE_COUNTS: Record<keyof Comparison["rates"], (row: StoredConversation) => Counted> = {
  answer: (row) => ({
    part: row.score?.answeredTurns ?? 0,
    whole: row.score?.questionTurns ?? 0,
  }),
  inTime: (row) => {
    const theirs = row.cues.filter(
      (cue) => cue.followsTurn !== null && row.turns[cue.followsTurn]?.speaker === "counterpart",
    );
    return { part: theirs.filter((cue) => cue.inTime).length, whole: theirs.length };
  },
  harmful: (row) => ({
    part: (row.final ?? []).filter((verdict) => verdict.label === "harmful").length,
    whole: row.final?.length ?? 0,
  }),
};

export function pairedRate(
  pairs: ReadonlyArray<readonly [Counted, Counted]>,
  random: Random,
  iterations = BOOTSTRAP_ITERATIONS,
): RateDiff {
  const pooled = (picked: ReadonlyArray<readonly [Counted, Counted]>, side: 0 | 1) => {
    const total = picked.reduce(
      (sum, pair) => ({ part: sum.part + pair[side].part, whole: sum.whole + pair[side].whole }),
      { part: 0, whole: 0 },
    );
    return ratio(total.part, total.whole);
  };
  const a = pooled(pairs, 0);
  const b = pooled(pairs, 1);
  if (pairs.length === 0 || a === null || b === null) return { a, b, diff: null, ci: null };
  const diffs: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration++) {
    const picked = pairs.map(
      () => pairs[Math.floor(random() * pairs.length)] as readonly [Counted, Counted],
    );
    const left = pooled(picked, 0);
    const right = pooled(picked, 1);
    if (left !== null && right !== null) diffs.push(right - left);
  }
  const low = percentile(diffs, 0.025);
  const high = percentile(diffs, 0.975);
  return { a, b, diff: b - a, ci: low === null || high === null ? null : [low, high] };
}

// Paired by scenario on the follows coachScore: B minus A.
export function compareRuns(
  a: readonly StoredConversation[],
  b: readonly StoredConversation[],
): Comparison {
  const rowsA = scoredByScenario(a);
  const rowsB = scoredByScenario(b);
  const movers = [...rowsA.entries()].flatMap(([scenarioId, rows]) => {
    const other = rowsB.get(scenarioId);
    return other === undefined ? [] : [{ scenarioId, a: meanScore(rows), b: meanScore(other) }];
  });
  const diffs = movers.map((mover) => mover.b - mover.a);
  const both = movers.map(
    ({ scenarioId }) => [rowsA.get(scenarioId) ?? [], rowsB.get(scenarioId) ?? []] as const,
  );
  const counted = (rows: readonly StoredConversation[], key: keyof Comparison["rates"]) =>
    rows.reduce(
      (sum, row) => {
        const { part, whole } = RATE_COUNTS[key](row);
        return { part: sum.part + part, whole: sum.whole + whole };
      },
      { part: 0, whole: 0 },
    );
  const rate = (key: keyof Comparison["rates"]) =>
    pairedRate(
      both.map(([left, right]) => [counted(left, key), counted(right, key)] as const),
      seeded(`compare-${key}`),
    );
  return {
    pairs: diffs.length,
    diff: mean(diffs),
    diffCi: bootstrapCi(diffs, seeded("compare")),
    movers: movers.sort((x, y) => y.b - y.a - (x.b - x.a)),
    rates: { answer: rate("answer"), inTime: rate("inTime"), harmful: rate("harmful") },
  };
}

const RATE_TITLES: Record<keyof Comparison["rates"], string> = {
  answer: "Answer rate",
  inTime: "Cues in time",
  harmful: "Harmful cues",
};

export type ComparedRun = {
  name: string;
  meta: Pick<RunMeta, "decider" | "deciderModel" | "mode" | "briefs" | "splitTurns" | "repeats">;
  rows: readonly StoredConversation[];
};

const modeOf = (meta: ComparedRun["meta"]) =>
  meta.decider === "on" ? `on (${meta.deciderModel ?? "unknown model"})` : "off";

export function compareMarkdown(first: ComparedRun, second: ComparedRun): string {
  const { name: nameA, rows: a } = first;
  const { name: nameB, rows: b } = second;
  if (first.meta.mode !== second.meta.mode) {
    throw new Error(
      `cannot compare ${nameA} (${first.meta.mode}) with ${nameB} (${second.meta.mode}): runs of different modes score different things`,
    );
  }
  const comparison = compareRuns(a, b);
  if (comparison.pairs === 0) {
    throw new Error(
      `nothing to compare: no scenario has a follows coachScore in both ${nameA} and ${nameB}`,
    );
  }
  const metricsA = metricsOf(a);
  const metricsB = metricsOf(b);
  const paired = metricsA.paired || metricsB.paired;
  const up = comparison.movers.slice(0, 5).filter((mover) => mover.b > mover.a);
  const down = [...comparison.movers]
    .reverse()
    .slice(0, 5)
    .filter((mover) => mover.b < mover.a);
  const moverRows = (list: typeof up) =>
    list.map((mover) => [
      mover.scenarioId,
      fmt(mover.a, 0),
      fmt(mover.b, 0),
      fmt(mover.b - mover.a, 0),
    ]);
  const side = (group: Group) => {
    const keys = [...new Set([...groupKeys(a, group), ...groupKeys(b, group)])].sort();
    return [
      `## ${GROUP_TITLES[group]}`,
      "",
      ...table(
        [
          group,
          "headline A",
          "headline B",
          "answer A",
          "answer B",
          ...(paired ? ["goal diff A", "goal diff B"] : []),
          "harmful A",
          "harmful B",
          "own-speech A",
          "own-speech B",
          "repeats A",
          "repeats B",
          "in time A",
          "in time B",
        ],
        keys.map((key) => {
          const ma = metricsOf(a.filter((row) => String(row[group]) === key));
          const mb = metricsOf(b.filter((row) => String(row[group]) === key));
          return [
            key,
            fmt(ma.headline),
            fmt(mb.headline),
            pct(ma.answerRate),
            pct(mb.answerRate),
            ...(paired ? [fmt(ma.goalDiff, 2), fmt(mb.goalDiff, 2)] : []),
            pct(ma.harmfulRate),
            pct(mb.harmfulRate),
            fmt(ma.ownSpeechPerConversation, 2),
            fmt(mb.ownSpeechPerConversation, 2),
            pct(ma.repeatRate),
            pct(mb.repeatRate),
            pct(ma.inTimeRate),
            pct(mb.inTimeRate),
          ];
        }),
      ),
      "",
    ];
  };
  const sameMode = first.meta.decider === second.meta.decider;
  const sameSetup =
    first.meta.briefs === second.meta.briefs &&
    first.meta.splitTurns === second.meta.splitTurns &&
    first.meta.repeats === second.meta.repeats;
  return [
    `# Compare A ${nameA} with B ${nameB}`,
    "",
    sameMode
      ? `Decider ${modeOf(first.meta)} in both runs.`
      : `The runs differ in decider mode: A ${modeOf(first.meta)}, B ${modeOf(second.meta)}.`,
    sameSetup
      ? modeLine(first.meta)
      : `The runs differ in setup: A ${modeLine(first.meta)} B ${modeLine(second.meta)}`,
    "",
    `- Headline A ${fmt(metricsA.headline)}${ci(metricsA.headlineCi)}, B ${fmt(metricsB.headline)}${ci(metricsB.headlineCi)}`,
    `- Paired difference B minus A: ${fmt(comparison.diff)}${ci(comparison.diffCi)} over ${comparison.pairs} scenarios`,
    ...(["answer", "inTime", "harmful"] as const).map((key) => {
      const { a: rateA, b: rateB, diff, ci: interval } = comparison.rates[key];
      const points = (value: number) => (100 * value).toFixed(1);
      return `- ${RATE_TITLES[key]} over the same scenarios: A ${pct(rateA)}, B ${pct(rateB)}, B minus A ${diff === null ? "-" : points(diff)} points${interval === null ? "" : ` [${points(interval[0])}, ${points(interval[1])}]`}`;
    }),
    `- Answer rate A ${pct(metricsA.answerRate)} (median ${ms(metricsA.answerMedianMs)}), B ${pct(metricsB.answerRate)} (median ${ms(metricsB.answerMedianMs)})`,
    ...(paired
      ? [
          `- Goal difference follows minus ignores: A ${fmt(metricsA.goalDiff, 2)}${ci(metricsA.goalDiffCi, 2)}, B ${fmt(metricsB.goalDiff, 2)}${ci(metricsB.goalDiffCi, 2)}`,
        ]
      : []),
    `- Harmful A ${pct(metricsA.harmfulRate)}, B ${pct(metricsB.harmfulRate)}; own-speech per conversation A ${fmt(metricsA.ownSpeechPerConversation, 2)}, B ${fmt(metricsB.ownSpeechPerConversation, 2)}; repeats A ${pct(metricsA.repeatRate)}, B ${pct(metricsB.repeatRate)}; in time A ${pct(metricsA.inTimeRate)}, B ${pct(metricsB.inTimeRate)}`,
    `- Cue latency median A ${ms(metricsA.latencyMedianMs)}, B ${ms(metricsB.latencyMedianMs)}; cue model time median A ${ms(metricsA.cueTimeMedianMs)}, B ${ms(metricsB.cueTimeMedianMs)}, 90th percentile A ${ms(metricsA.cueTimeP90Ms)}, B ${ms(metricsB.cueTimeP90Ms)}`,
    `- Per conversation: cue model calls A ${fmt(metricsA.cueCallsPerConversation)}, B ${fmt(metricsB.cueCallsPerConversation)}; cues on the lens A ${fmt(metricsA.shownPerConversation)}, B ${fmt(metricsB.shownPerConversation)}; decider calls A ${fmt(metricsA.deciderCallsPerConversation)}, B ${fmt(metricsB.deciderCallsPerConversation)}`,
    `- Their turns ending in no_cue A ${metricsA.noCueTurns} of ${metricsA.theirTurns}, B ${metricsB.noCueTurns} of ${metricsB.theirTurns}`,
    "",
    "## Turns that needed a cue and got none in time",
    "",
    ...table(
      ["reason", "turns A", "turns B", "points A", "points B"],
      MISS_REASONS.filter(
        (reason) => metricsA.misses[reason].turns + metricsB.misses[reason].turns > 0,
      ).map((reason) => [
        MISS_TITLES[reason],
        String(metricsA.misses[reason].turns),
        String(metricsB.misses[reason].turns),
        fmt(metricsA.misses[reason].points),
        fmt(metricsB.misses[reason].points),
      ]),
    ),
    "",
    "## Moved up most",
    "",
    ...table(["scenario", "A", "B", "B - A"], moverRows(up)),
    "",
    "## Moved down most",
    "",
    ...table(["scenario", "A", "B", "B - A"], moverRows(down)),
    "",
    ...side("speakerCondition"),
    ...side("noiseLevel"),
    ...side("useCase"),
  ].join("\n");
}
