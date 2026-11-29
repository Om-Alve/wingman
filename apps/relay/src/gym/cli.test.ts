import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadFrozen, loadRecall, loadScenarios, parseRunArgs, planJobs } from "./cli";
import { seeded } from "./random";
import {
  compareMarkdown,
  HISTORY_HEADER,
  historyLine,
  pairedRate,
  type RunMeta,
  type StoredConversation,
} from "./report";

test("--decider defaults to off without a decision model and must be explicit with one", () => {
  const decider = (argv: string[], configured: boolean) =>
    parseRunArgs(["--set", "dev", ...argv], configured).decider;
  expect(decider([], false)).toBe("off");
  expect(decider(["--decider", "off"], false)).toBe("off");
  expect(decider(["--decider", "on"], true)).toBe("on");
  expect(decider(["--decider", "off"], true)).toBe("off");
  expect(() => decider([], true)).toThrow(
    "DECISION_* is set, so say --decider on or --decider off to choose what the run scores",
  );
  expect(() => decider(["--decider", "on"], false)).toThrow(
    "--decider on needs DECISION_BASE_URL, DECISION_API_KEY, and DECISION_MODEL",
  );
  expect(() => decider(["--decider", "maybe"], true)).toThrow("decider Invalid option");
});

const META: RunMeta = {
  label: "main-on-a",
  startedAt: "2026-11-27T10:00:00.000Z",
  commit: "abc1234",
  dirty: true,
  set: "dev",
  policies: ["follows"],
  degrade: "none",
  decider: "on",
  deciderModel: "Decision-1.1",
  mode: "replay",
  briefs: "real",
  splitTurns: false,
  repeats: 1,
  scenarios: 0,
  concurrency: 12,
  peopleModel: "luna-hermes",
  cueModel: "luna-hermes",
  judgeModel: "claude-opus-5-5",
  wallMs: 0,
  failed: [],
};

test("history has a decider column after degrade, then the mode", () => {
  const header = HISTORY_HEADER.split("\t");
  const line = historyLine(META, []).split("\t");
  expect(header.slice(4, 9)).toEqual(["set", "degrade", "decider", "mode", "conversations"]);
  expect(line).toEqual([
    "2026-11-27",
    "abc1234",
    "dirty",
    "main-on-a",
    "dev",
    "none",
    "on",
    "replay",
    "0",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
    "-",
  ]);
  expect(line).toHaveLength(header.length);
});

const row = (scenarioId: string, coachScore: number): StoredConversation => ({
  scenarioId,
  mode: "closed",
  policy: "follows",
  split: false,
  repeat: 0,
  degrade: "none",
  speakerCondition: "clean",
  noiseLevel: "none",
  turns: [],
  cues: [],
  endReason: "counterpart_ended",
  wallMs: 1_000,
  asks: [],
  decisions: [],
  noCues: [],
  cueErrors: [],
  useCase: "job_interview",
  judgment: {
    cues: [],
    counterpartTurns: [],
    goalAttainment: 1,
    goalQuote: "",
    goalReason: "",
  },
  judgeError: null,
  final: [],
  score: {
    coachScore,
    scoredTurns: 1,
    ownSpeechCues: 0,
    questionTurns: 0,
    answeredTurns: 0,
    answerLatenciesMs: [],
  },
  calls: { people: 0, cue: 0, decider: 0, judge: 0, generate: 0 },
});

const CLOSED = { mode: "closed", briefs: "rules", splitTurns: false, repeats: 1 } as const;

test("compare refuses runs with no scenario in common and names a difference in decider mode", () => {
  const off = { decider: "off", deciderModel: null, ...CLOSED } as const;
  const on = { decider: "on", deciderModel: "Decision-1.1", ...CLOSED } as const;
  expect(() =>
    compareMarkdown(
      { name: "a", meta: off, rows: [row("job-interview-1", 10)] },
      { name: "b", meta: on, rows: [row("job-interview-2", 20)] },
    ),
  ).toThrow("nothing to compare: no scenario has a follows coachScore in both a and b");
  const lines = compareMarkdown(
    { name: "a", meta: off, rows: [row("job-interview-1", 10)] },
    { name: "b", meta: on, rows: [row("job-interview-1", 30)] },
  ).split("\n");
  expect(lines.slice(0, 6)).toEqual([
    "# Compare A a with B b",
    "",
    "The runs differ in decider mode: A off, B on (Decision-1.1).",
    "Closed loop with simulated people, the rules' briefs with no prepared answers.",
    "",
    "- Headline A 10.0 [10.0, 10.0], B 30.0 [30.0, 30.0]",
  ]);
  expect(
    compareMarkdown(
      { name: "a", meta: on, rows: [row("job-interview-1", 10)] },
      { name: "b", meta: on, rows: [row("job-interview-1", 30)] },
    ).split("\n")[2],
  ).toBe("Decider on (Decision-1.1) in both runs.");
});

test("--mode defaults to closed with the rules' brief, and replay to the real brief", () => {
  const parsed = (argv: string[]) => {
    const { mode, briefs, splitTurns, policies } = parseRunArgs(["--set", "dev", ...argv], true);
    return { mode, briefs, splitTurns, policies };
  };
  expect(parsed(["--decider", "on"])).toEqual({
    mode: "closed",
    briefs: "rules",
    splitTurns: false,
    policies: ["follows", "ignores"],
  });
  expect(parsed(["--decider", "on", "--mode", "replay"])).toEqual({
    mode: "replay",
    briefs: "real",
    splitTurns: false,
    policies: [],
  });
  expect(
    parsed(["--decider", "on", "--mode", "replay", "--briefs", "rules", "--split-turns"]),
  ).toEqual({ mode: "replay", briefs: "rules", splitTurns: true, policies: [] });
  expect(parsed(["--decider", "on", "--briefs", "real", "--policies", "follows"])).toEqual({
    mode: "closed",
    briefs: "real",
    splitTurns: false,
    policies: ["follows"],
  });
  expect(() => parsed(["--decider", "on", "--split-turns"])).toThrow(
    "--split-turns needs --mode replay",
  );
  expect(() => parsed(["--decider", "on", "--mode", "replay", "--policies", "follows"])).toThrow(
    "--policies does not apply to replay, which plays the frozen wearer",
  );
  expect(() =>
    parseRunArgs(["--set", "test", "--mode", "replay", "--decider", "on"], true),
  ).toThrow("replay has frozen conversations for dev only");
  expect(() => parsed(["--decider", "on", "--briefs", "fancy"])).toThrow("briefs Invalid option");
});

test("the lab plays the frozen conversations from the real brief, with repeats and no decider", () => {
  const { mode, briefs, policies, decider, repeats } = parseRunArgs(
    ["--set", "dev", "--mode", "lab", "--repeats", "3"],
    true,
  );
  expect({ mode, briefs, policies, decider, repeats }).toEqual({
    mode: "lab",
    briefs: "real",
    policies: [],
    decider: "off",
    repeats: 3,
  });
  const lab = (argv: string[]) => () =>
    parseRunArgs(["--set", "dev", "--mode", "lab", ...argv], true);
  expect(lab(["--decider", "on"])).toThrow("--decider does not apply to the lab");
  expect(lab(["--split-turns"])).toThrow("--split-turns needs --mode replay");
  expect(() => parseRunArgs(["--set", "dev", "--decider", "on", "--repeats", "2"], true)).toThrow(
    "--repeats needs --mode replay or lab",
  );
});

test("compare refuses a replay run against a closed-loop run, and names a difference in briefs", () => {
  const closed = { decider: "on", deciderModel: "Decision-1.1", ...CLOSED } as const;
  const replay = { ...closed, mode: "replay", briefs: "real" } as const;
  expect(() =>
    compareMarkdown(
      { name: "a", meta: closed, rows: [row("job-interview-1", 10)] },
      { name: "b", meta: replay, rows: [row("job-interview-1", 20)] },
    ),
  ).toThrow(
    "cannot compare a (closed) with b (replay): runs of different modes score different things",
  );
  const lines = compareMarkdown(
    { name: "a", meta: replay, rows: [row("job-interview-1", 10)] },
    { name: "b", meta: { ...replay, briefs: "rules" }, rows: [row("job-interview-1", 20)] },
  ).split("\n");
  expect(lines[3]).toBe(
    "The runs differ in setup: A Replay of the frozen conversations, real briefs with prepared answers. B Replay of the frozen conversations, the rules' briefs with no prepared answers.",
  );
});

test("compare gives pooled rates over the shared scenarios with a resampled interval", () => {
  const pair = (a: number, b: number) =>
    [
      { part: a, whole: 4 },
      { part: b, whole: 4 },
    ] as const;
  const constant = pairedRate([pair(1, 2), pair(1, 2), pair(1, 2)], () => 0.5);
  expect(constant).toEqual({ a: 0.25, b: 0.5, diff: 0.25, ci: [0.25, 0.25] });
  const mixed = pairedRate([pair(0, 4), pair(4, 4)], seeded("test"), 200);
  expect([mixed.a, mixed.b, mixed.diff]).toEqual([0.5, 1, 0.5]);
  expect(mixed.ci).toEqual([0, 1]);
  expect(pairedRate([], () => 0.5)).toEqual({ a: null, b: null, diff: null, ci: null });
});

test("a scenario played several times counts once in the headline, at the mean of its plays", () => {
  expect(
    parseRunArgs(["--set", "dev", "--decider", "on", "--mode", "replay", "--repeats", "3"], true)
      .repeats,
  ).toBe(3);
  expect(parseRunArgs(["--set", "dev", "--decider", "on"], true).repeats).toBe(1);
  expect(() => parseRunArgs(["--set", "dev", "--decider", "on", "--repeats", "3"], true)).toThrow(
    "--repeats needs --mode replay or lab",
  );
  const replay = { ...CLOSED, decider: "on", deciderModel: null, mode: "replay" } as const;
  const lines = compareMarkdown(
    {
      name: "a",
      meta: { ...replay, repeats: 2 },
      rows: [
        row("job-interview-1", 10),
        { ...row("job-interview-1", 30), repeat: 1 },
        row("job-interview-2", 0),
      ],
    },
    { name: "b", meta: replay, rows: [row("job-interview-1", 40), row("job-interview-2", 10)] },
  ).split("\n");
  expect(lines.slice(3, 7)).toEqual([
    "The runs differ in setup: A Replay of the frozen conversations, each played 2 times and scored at the mean, the rules' briefs with no prepared answers. B Replay of the frozen conversations, the rules' briefs with no prepared answers.",
    "",
    "- Headline A 10.0 [0.0, 20.0], B 25.0 [10.0, 40.0]",
    "- Paired difference B minus A: 15.0 [10.0, 20.0] over 2 scenarios",
  ]);
});

test("a closed-loop run with a scenario that has no recall stops before any conversation plays", () => {
  const scenarios = loadScenarios().slice(0, 2);
  const [first, second] = scenarios.map((scenario) => scenario.id);
  if (first === undefined || second === undefined) throw new Error("the scenario set is short");
  const closed = { mode: "closed", policies: ["follows", "ignores"], repeats: 1 } as const;
  const recalls = new Map([
    [first, "what the first wearer recalls"],
    [second, "what the second wearer recalls"],
  ]);
  const jobs = planJobs(closed, scenarios, new Map(), recalls);
  expect(
    jobs.map((job) => (job.mode === "closed" ? [job.scenario.id, job.policy, job.recall] : null)),
  ).toEqual([
    [first, "follows", "what the first wearer recalls"],
    [first, "ignores", "what the first wearer recalls"],
    [second, "follows", "what the second wearer recalls"],
    [second, "ignores", "what the second wearer recalls"],
  ]);
  expect(() => planJobs(closed, scenarios, new Map(), new Map([[first, "recalled"]]))).toThrow(
    `no recall for ${second}; run gym:recall`,
  );
});

test("replay and the lab plan their conversations with no recall at all", () => {
  const frozen = loadFrozen();
  const scenarios = loadScenarios()
    .filter((scenario) => frozen.has(scenario.id))
    .slice(0, 2);
  expect(scenarios).toHaveLength(2);
  for (const mode of ["replay", "lab"] as const) {
    const jobs = planJobs({ mode, policies: [], repeats: 2 }, scenarios, frozen, new Map());
    expect(jobs.map((job) => [job.mode, job.scenario.id])).toEqual(
      [...scenarios, ...scenarios].map((scenario) => [mode, scenario.id]),
    );
  }
});

test("the recall file is read by scenario, and a file not yet built holds no recall", () => {
  const dir = mkdtempSync(join(tmpdir(), "gym-recall-"));
  try {
    const file = join(dir, "recall.json");
    expect(loadRecall(file)).toEqual(new Map());
    writeFileSync(
      file,
      JSON.stringify({
        builtAt: "2026-11-29T10:00:00.000Z",
        model: "claude-opus-5-5",
        recalls: [{ scenarioId: "raise-request-1", recall: "about a fifth", attempts: 1 }],
      }),
    );
    expect(loadRecall(file)).toEqual(new Map([["raise-request-1", "about a fifth"]]));
  } finally {
    rmSync(dir, { recursive: true });
  }
});
