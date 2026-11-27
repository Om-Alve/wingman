import { CUE_LABELS, type CueReason, type FinalCue, JUDGE_REASONS, type Judgment } from "./judge";
import type { CallCounter } from "./models";
import type { Policy } from "./people";
import { seeded } from "./random";
import type { ConversationRecord } from "./run";
import type { UseCase } from "./scenario";
import { bootstrapCi, type ConversationScore, mean, percentile } from "./score";

export type StoredConversation = ConversationRecord & {
  useCase: UseCase;
  judgment: Judgment | null;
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
};

const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

function judged(rows: readonly StoredConversation[]): StoredConversation[] {
  return rows.filter((row) => row.score !== null && row.final !== null && row.judgment !== null);
}

// Cue figures describe the coached conversations, the ones the headline scores.
function coached(rows: readonly StoredConversation[]): StoredConversation[] {
  const follows = rows.filter((row) => row.policy === "follows");
  return follows.length > 0 ? follows : [...rows];
}

function goalsBy(rows: readonly StoredConversation[], policy: Policy): Map<string, number> {
  return new Map(
    rows
      .filter((row) => row.policy === policy && row.judgment !== null)
      .map((row) => [row.scenarioId, row.judgment?.goalAttainment ?? 0]),
  );
}

function sumCalls(rows: readonly StoredConversation[]): CallCounter {
  const total: CallCounter = { people: 0, cue: 0, judge: 0, generate: 0 };
  for (const row of rows) {
    for (const key of Object.keys(total) as Array<keyof CallCounter>) total[key] += row.calls[key];
  }
  return total;
}

// The intervals use fixed seeds, so the same rows always give the same interval.
export function metricsOf(rows: readonly StoredConversation[]): Metrics {
  const done = judged(rows);
  const focus = coached(done);
  const scores = focus.flatMap((row) =>
    row.policy === "follows" && row.score?.coachScore != null ? [row.score.coachScore] : [],
  );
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
  const onTheirTurns = cues.filter(
    ({ cue, row }) =>
      cue.followsTurn !== null && row.turns[cue.followsTurn]?.speaker === "counterpart",
  );
  const latencies = cues.flatMap(({ cue }) => (cue.latencyMs === null ? [] : [cue.latencyMs]));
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
  const lines = groupKeys(rows, group).map((key) => {
    const metrics = metricsOf(rows.filter((row) => String(row[group]) === key));
    return [key, ...BREAKDOWN_COLUMNS.map(([, cell]) => cell(metrics))];
  });
  return [
    `## ${GROUP_TITLES[group]}`,
    "",
    ...table([group, ...BREAKDOWN_COLUMNS.map(([name]) => name)], lines),
    "",
  ];
}

export type RunMeta = {
  label: string;
  startedAt: string;
  commit: string;
  dirty: boolean;
  set: string;
  policies: Policy[];
  degrade: string;
  scenarios: number;
  concurrency: number;
  peopleModel: string;
  cueModel: string;
  judgeModel: string;
  wallMs: number;
  // Conversations that could not be played, with the reason.
  failed: string[];
};

export function headlineLines(metrics: Metrics): string[] {
  return [
    `- Headline (mean coachScore under follows, -100 to 100, 0 is a silent coach): ${fmt(metrics.headline)}${ci(metrics.headlineCi)}`,
    `- Answer rate on questions and objections: ${pct(metrics.answerRate)} of ${metrics.questionTurns}, median time to suggestion ${ms(metrics.answerMedianMs)}`,
    `- Goal attainment: follows ${fmt(metrics.goalFollows, 2)}, ignores ${fmt(metrics.goalIgnores, 2)}, paired difference ${fmt(metrics.goalDiff, 2)}${ci(metrics.goalDiffCi, 2)} over ${metrics.pairs} pairs`,
  ];
}

export function summaryMarkdown(meta: RunMeta, rows: readonly StoredConversation[]): string {
  const metrics = metricsOf(rows);
  const errors = rows.filter((row) => row.judgeError !== null);
  return [
    `# Gym run ${meta.label}`,
    "",
    `Started ${meta.startedAt} on commit ${meta.commit}${meta.dirty ? " (dirty tree)" : ""}. Set ${meta.set}, ${meta.scenarios} scenarios, policies ${meta.policies.join(", ")}, degrade ${meta.degrade}, concurrency ${meta.concurrency}.`,
    `People ${meta.peopleModel}, cues ${meta.cueModel}, judge ${meta.judgeModel}. Wall time ${(meta.wallMs / 60_000).toFixed(1)} min.`,
    "",
    "## Headline",
    "",
    ...headlineLines(metrics),
    `- Harmful cues ${pct(metrics.harmfulRate)}, cues on the wearer's own speech ${fmt(metrics.ownSpeechPerConversation, 2)} per conversation, repeats ${pct(metrics.repeatRate)}, in time ${pct(metrics.inTimeRate)}`,
    `- Cue latency median ${ms(metrics.latencyMedianMs)}, 90th percentile ${ms(metrics.latencyP90Ms)}, over ${metrics.cues} cues`,
    `- Turns attributed to the right speaker: ${pct(metrics.speakerAccuracy)}, to the wrong one ${pct(metrics.speakerWrong)}, never announced ${pct(metrics.speakerAccuracy === null || metrics.speakerWrong === null ? null : 1 - metrics.speakerAccuracy - metrics.speakerWrong)}`,
    `- Conversations ${metrics.conversations}, judged ${metrics.judged}, failed to play ${meta.failed.length}. Failed cue requests and tracking problems ${metrics.cueErrors}.`,
    `- Model calls: people ${metrics.calls.people}, cue ${metrics.calls.cue}, judge ${metrics.calls.judge}`,
    "",
    "Cue figures cover the follows conversations. Goal figures pair follows with ignores by scenario.",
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

export type Comparison = {
  pairs: number;
  diff: number | null;
  diffCi: [number, number] | null;
  movers: Array<{ scenarioId: string; a: number; b: number }>;
};

// Paired by scenario on the follows coachScore: B minus A.
export function compareRuns(
  a: readonly StoredConversation[],
  b: readonly StoredConversation[],
): Comparison {
  const scoresOf = (rows: readonly StoredConversation[]) =>
    new Map(
      rows.flatMap((row) =>
        row.policy === "follows" && row.score?.coachScore != null
          ? [[row.scenarioId, row.score.coachScore] as const]
          : [],
      ),
    );
  const left = scoresOf(a);
  const right = scoresOf(b);
  const movers = [...left.entries()].flatMap(([scenarioId, score]) => {
    const other = right.get(scenarioId);
    return other === undefined ? [] : [{ scenarioId, a: score, b: other }];
  });
  const diffs = movers.map((mover) => mover.b - mover.a);
  return {
    pairs: diffs.length,
    diff: mean(diffs),
    diffCi: bootstrapCi(diffs, seeded("compare")),
    movers: movers.sort((x, y) => y.b - y.a - (x.b - x.a)),
  };
}

export function compareMarkdown(
  names: readonly [string, string],
  a: readonly StoredConversation[],
  b: readonly StoredConversation[],
): string {
  const comparison = compareRuns(a, b);
  const [nameA, nameB] = names;
  const metricsA = metricsOf(a);
  const metricsB = metricsOf(b);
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
          "goal diff A",
          "goal diff B",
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
            fmt(ma.goalDiff, 2),
            fmt(mb.goalDiff, 2),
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
  return [
    `# Compare A ${nameA} with B ${nameB}`,
    "",
    `- Headline A ${fmt(metricsA.headline)}${ci(metricsA.headlineCi)}, B ${fmt(metricsB.headline)}${ci(metricsB.headlineCi)}`,
    `- Paired difference B minus A: ${fmt(comparison.diff)}${ci(comparison.diffCi)} over ${comparison.pairs} scenarios`,
    `- Answer rate A ${pct(metricsA.answerRate)} (median ${ms(metricsA.answerMedianMs)}), B ${pct(metricsB.answerRate)} (median ${ms(metricsB.answerMedianMs)})`,
    `- Goal difference follows minus ignores: A ${fmt(metricsA.goalDiff, 2)}${ci(metricsA.goalDiffCi, 2)}, B ${fmt(metricsB.goalDiff, 2)}${ci(metricsB.goalDiffCi, 2)}`,
    `- Harmful A ${pct(metricsA.harmfulRate)}, B ${pct(metricsB.harmfulRate)}; own-speech per conversation A ${fmt(metricsA.ownSpeechPerConversation, 2)}, B ${fmt(metricsB.ownSpeechPerConversation, 2)}; repeats A ${pct(metricsA.repeatRate)}, B ${pct(metricsB.repeatRate)}; in time A ${pct(metricsA.inTimeRate)}, B ${pct(metricsB.inTimeRate)}`,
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
