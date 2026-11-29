import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { briefChoice, CachedBriefsSchema } from "./briefs";
import { BRIEFS_FILE, SCENARIOS_FILE } from "./env";
import { freeze } from "./fixtures";
import { ScenarioSetSchema } from "./scenario";

const SCENARIOS = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));

const turn = (
  index: number,
  speaker: "wearer" | "counterpart",
  text: string,
  heard: string[],
  startedAtMs: number,
  endedAtMs: number,
  replyDelayMs: number | null,
) => ({
  index,
  speaker,
  text,
  heard,
  voiceId: speaker === "counterpart" ? 0 : 1,
  startedAtMs,
  endedAtMs,
  decidedSpeaker: "them",
  replyDelayMs,
  shownCueId: "old-cue",
  usedCue: false,
});

const row = (scenarioId: string, policy: string) => ({
  scenarioId,
  policy,
  degrade: "none",
  speakerCondition: "clean",
  noiseLevel: "light",
  endReason: "counterpart_ended",
  turns: [
    turn(
      0,
      "counterpart",
      "Welcome in, glad you made it. Why this role?",
      ["Welcome in, glad you made it.", "Why this roll?"],
      1_000,
      4_000,
      1_300,
    ),
    turn(1, "wearer", "I like release tooling.", ["I like release tooling."], 6_000, 7_300, 900),
  ],
  cues: [{ id: "old-cue", text: "Say you like their tooling." }],
  judgment: null,
});

let dir: string | null = null;

afterEach(() => {
  if (dir !== null) rmSync(dir, { recursive: true });
  dir = null;
});

test("freeze keeps the ignores conversation of each dev scenario, without its cues, with judged needs", async () => {
  dir = mkdtempSync(join(tmpdir(), "gym-freeze-"));
  writeFileSync(
    join(dir, "conversations.jsonl"),
    [
      row("job-interview-2", "follows"),
      row("job-interview-2", "ignores"),
      row("job-interview-3", "ignores"),
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ commit: "4620615", label: "baseline" }));
  const judged: string[][] = [];
  const set = await freeze(
    dir,
    SCENARIOS,
    async (scenario, turns) => {
      judged.push([scenario.id, ...turns.map((record) => record.text)]);
      return [{ turn: 1, kind: "question_to_wearer", cueNeeded: true }];
    },
    "claude-opus-5-5",
  );
  expect(judged).toEqual([
    ["job-interview-2", "Welcome in, glad you made it. Why this role?", "I like release tooling."],
  ]);
  expect(set).toEqual({
    source: { run: dir.split("/").at(-1), commit: "4620615", policy: "ignores" },
    judgeModel: "claude-opus-5-5",
    conversations: [
      {
        scenarioId: "job-interview-2",
        speakerCondition: "clean",
        noiseLevel: "light",
        endReason: "counterpart_ended",
        turns: [
          {
            speaker: "counterpart",
            text: "Welcome in, glad you made it. Why this role?",
            // Six words, then three: the first segment arrived two thirds of the way through.
            segments: [
              { text: "Welcome in, glad you made it.", atMs: 3_000 },
              { text: "Why this roll?", atMs: 4_000 },
            ],
            voiceId: 0,
            startedAtMs: 1_000,
            endedAtMs: 4_000,
            replyDelayMs: 1_300,
            need: { kind: "question_to_wearer", cueNeeded: true },
          },
          {
            speaker: "wearer",
            text: "I like release tooling.",
            segments: [{ text: "I like release tooling.", atMs: 7_300 }],
            voiceId: 1,
            startedAtMs: 6_000,
            endedAtMs: 7_300,
            replyDelayMs: null,
            need: null,
          },
        ],
      },
    ],
  });
});

test("the cached briefs, written before a brief had a company line or beliefs, still parse without either", () => {
  const cached = CachedBriefsSchema.parse(JSON.parse(readFileSync(BRIEFS_FILE, "utf8")));
  expect(cached.briefs.length).toBeGreaterThan(0);
  for (const { brief } of cached.briefs) {
    expect(brief.person).not.toHaveProperty("companyLine");
    expect(brief).not.toHaveProperty("beliefs");
  }
});

test("the coach gets the rules' brief or the cached real one, and a missing cached brief stops the run", () => {
  const scenario = SCENARIOS.find((candidate) => candidate.id === "job-interview-2");
  if (scenario === undefined) throw new Error("job-interview-2 is missing");
  const rules = briefChoice(scenario, "rules", new Map());
  expect([rules.id, rules.ask, rules.ifAsked]).toEqual([
    "brief-job-interview-2",
    // The rules' ask for this goal does not fit the lens, so there is none, not a cut one.
    "",
    undefined,
  ]);
  const real = { ...rules, ask: "Could I join your platform team?", ifAsked: [] };
  expect(briefChoice(scenario, "real", new Map([[scenario.id, real]]))).toBe(real);
  expect(() => briefChoice(scenario, "real", new Map())).toThrow(
    "no cached brief for job-interview-2; run gym:briefs",
  );
});
