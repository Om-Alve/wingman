import { expect, test } from "vitest";
import { showConversation } from "./cli";
import { newTracked, trackingSink } from "./coach";
import { metricsOf, type StoredConversation } from "./report";
import type { TurnRecord } from "./run";

const PREPARED = "Yes. I can start in late November, three days a week.";

const turn = (index: number, speaker: TurnRecord["speaker"], endedAtMs: number): TurnRecord => ({
  index,
  speaker,
  text: speaker === "counterpart" ? "Can you work during term?" : "I think so.",
  heard: [],
  voiceId: speaker === "counterpart" ? 0 : 1,
  startedAtMs: endedAtMs - 2_000,
  endedAtMs,
  decidedSpeaker: null,
  replyDelayMs: speaker === "counterpart" ? 1_300 : null,
  shownCueId: null,
  usedCue: false,
});

function lensAt(nowMs: number, newestTheirs: number | null) {
  const tracked = newTracked();
  tracked.turns.push(turn(0, "counterpart", 4_000), turn(1, "wearer", 9_000));
  tracked.newestTheirs = newestTheirs;
  let clock = nowMs;
  const sink = trackingSink(tracked, {
    degrade: "none",
    restatement: "I'm Ana.",
    prepared: [PREPARED],
    now: () => clock,
    later: () => undefined,
  });
  return {
    tracked,
    send(text: string, atMs: number) {
      clock = atMs;
      sink.send({ type: "cue", cue: { id: `c-${atMs}`, kind: "say", text } });
    },
  };
}

test("a prepared answer with no request behind it follows the newest finished turn of theirs and is marked", () => {
  const lens = lensAt(0, 0);
  lens.send(PREPARED, 4_800);
  lens.send("A line nobody asked for.", 5_000);
  expect(lens.tracked.cues).toEqual([
    {
      id: "c-4800",
      kind: "say",
      text: PREPARED,
      receivedAtMs: 4_800,
      followsTurn: 0,
      coachTurn: null,
      askedAtMs: null,
      answeredAtMs: null,
      prepared: true,
      latencyMs: 1_400,
      inTime: true,
    },
  ]);
  expect(lens.tracked.cueErrors).toEqual(["cue matched no request"]);
});

test("a cue a request wrote is not a prepared answer, even with the same text", () => {
  const lens = lensAt(0, 0);
  lens.tracked.coachToGym.push(0);
  lens.tracked.asks.push({
    coachTurn: 0,
    askedAtMs: 4_250,
    answeredAtMs: 5_000,
    who: "them",
    draft: { kind: "say", text: PREPARED },
    sent: false,
    dropped: null,
  });
  lens.send(PREPARED, 5_000);
  expect(lens.tracked.cues.map((cue) => [cue.prepared, cue.coachTurn, cue.askedAtMs])).toEqual([
    [false, 0, 4_250],
  ]);
});

test("the summary counts prepared answers with their time from the turn, and show marks them", () => {
  const lens = lensAt(0, 0);
  lens.send(PREPARED, 4_800);
  const row: StoredConversation = {
    scenarioId: "internship-ask-1",
    mode: "replay",
    policy: "frozen",
    split: false,
    repeat: 0,
    degrade: "none",
    speakerCondition: "clean",
    noiseLevel: "none",
    turns: lens.tracked.turns,
    cues: lens.tracked.cues,
    endReason: "counterpart_ended",
    wallMs: 12_000,
    asks: [],
    decisions: [],
    noCues: [],
    cueErrors: [],
    useCase: "internship_ask",
    judgment: null,
    judgeError: "not judged",
    final: null,
    score: null,
    calls: { people: 0, cue: 0, decider: 0, judge: 0, generate: 0 },
  };
  const metrics = metricsOf([
    {
      ...row,
      judgment: {
        cues: [],
        counterpartTurns: [],
        goalAttainment: null,
        goalQuote: "",
        goalReason: "",
      },
      final: [],
      score: {
        coachScore: 0,
        scoredTurns: 1,
        ownSpeechCues: 0,
        questionTurns: 0,
        answeredTurns: 0,
        answerLatenciesMs: [],
      },
    },
  ]);
  expect([metrics.preparedCues, metrics.preparedMedianMs]).toEqual([1, 1_400]);
  const shown = showConversation(row, undefined).split("\n");
  expect(shown.filter((line) => line.includes("C1"))).toEqual([
    `  >> C1 SAY (prepared answer): ${PREPARED}`,
  ]);
  expect(shown).toContain("     [no request; on the lens 4.8 s]");
  expect(shown[0]).toBe(
    "== internship-ask-1 (internship_ask), replay, degrade none, speaker ids clean, noise none, decider off",
  );
});
