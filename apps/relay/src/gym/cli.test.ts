import { expect, test } from "vitest";
import { parseRunArgs } from "./cli";
import {
  compareMarkdown,
  HISTORY_HEADER,
  historyLine,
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
  scenarios: 0,
  concurrency: 12,
  peopleModel: "luna-hermes",
  cueModel: "luna-hermes",
  judgeModel: "claude-opus-5-5",
  wallMs: 0,
  failed: [],
};

test("history has a decider column after degrade", () => {
  const header = HISTORY_HEADER.split("\t");
  const line = historyLine(META, []).split("\t");
  expect(header.slice(4, 8)).toEqual(["set", "degrade", "decider", "conversations"]);
  expect(line).toEqual([
    "2026-11-27",
    "abc1234",
    "dirty",
    "main-on-a",
    "dev",
    "none",
    "on",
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
  policy: "follows",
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

test("compare refuses runs with no scenario in common and names a difference in decider mode", () => {
  const off = { decider: "off", deciderModel: null } as const;
  const on = { decider: "on", deciderModel: "Decision-1.1" } as const;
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
  expect(lines.slice(0, 5)).toEqual([
    "# Compare A a with B b",
    "",
    "The runs differ in decider mode: A off, B on (Decision-1.1).",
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
