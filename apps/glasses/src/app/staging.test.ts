import { type ServerMessage, STAGE_TEXT_MAX, type StagedBrief } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { type AppEvent, reduce, type Step } from "./reduce";
import { render } from "./render";
import { LOST_LINK, readyRows, type Staging, stagingRow } from "./staging";
import type { AppState, HomeScreen } from "./state";
import { RADAR, stateOn } from "./test-fixtures";

const HOME: HomeScreen = { kind: "home", cursor: 0 };
const TIM_TEXT = "Tim Cook from Apple, I want an internship";
const TIM: StagedBrief = {
  briefId: "brief-tim",
  name: "Tim Cook",
  company: "Apple",
  headline: "CEO at Apple",
  goal: "an internship",
  createdAt: "2026-11-25T09:58:00.000Z",
};

const step = (state: AppState, event: AppEvent): Step => reduce(state, event);
const stage = (state: AppState, text = TIM_TEXT, stageId = "s1") =>
  step(state, { type: "stage", stageId, text });
const receive = (state: AppState, message: ServerMessage) =>
  step(state, { type: "server", message }).state;
const rows = (state: AppState) => state.staging.map(stagingRow);

describe("typing a sentence to stage", () => {
  test("sends stage_brief, lists the sentence, and leaves the lens alone", () => {
    const before = stateOn(HOME);
    const { state, effects } = stage(before, `  ${TIM_TEXT}  `);
    expect(effects).toEqual([
      { type: "send", message: { type: "stage_brief", stageId: "s1", text: TIM_TEXT } },
    ]);
    expect(rows(state)).toEqual([
      { text: TIM_TEXT, status: "Reading your sentence...", tone: "busy" },
    ]);
    expect(state.screen).toEqual(HOME);
    expect(render(state)).toEqual(render(before));
  });

  test("blank text does nothing", () => {
    expect(stage(stateOn(HOME), "   ")).toEqual({ state: stateOn(HOME), effects: [] });
  });

  test("text past the protocol's limit is cut to it, so the relay never rejects it", () => {
    const { effects } = stage(stateOn(HOME), "x".repeat(STAGE_TEXT_MAX + 40));
    expect(effects).toEqual([
      {
        type: "send",
        message: { type: "stage_brief", stageId: "s1", text: "x".repeat(STAGE_TEXT_MAX) },
      },
    ]);
  });

  test.each(["offline", "connecting", "unpaired"] as const)(
    "while %s nothing is sent and the phone says the relay is offline",
    (link) => {
      const { state, effects } = stage(stateOn(HOME, { link }));
      expect(effects).toEqual([]);
      expect(rows(state)).toEqual([
        { text: TIM_TEXT, status: "Failed: Relay offline", tone: "failed" },
      ]);
    },
  );

  test("the fixture link stages like a relay", () => {
    expect(stage(stateOn(HOME, { link: "fixture" })).effects).toHaveLength(1);
  });

  test("keeps the five newest sentences, newest first", () => {
    let state = stateOn(HOME);
    for (let n = 1; n <= 7; n++) state = stage(state, `Person ${n}`, `s${n}`).state;
    expect(state.staging.map((entry) => entry.stageId)).toEqual(["s7", "s6", "s5", "s4", "s3"]);
  });
});

describe("a staged run on the phone", () => {
  const sent = stage(stateOn(HOME)).state;
  const progress = (
    step: "people" | "writing",
    status: "started" | "done",
    detail: string,
  ): ServerMessage => ({ type: "stage_progress", stageId: "s1", step, status, detail });

  test("shows how far research got and its newest finished step", () => {
    const started = receive(sent, progress("people", "started", ""));
    expect(rows(started)[0]?.status).toBe("Researching 0/7: Starting");
    const found = receive(started, progress("people", "done", "LinkedIn profile found"));
    expect(rows(found)[0]?.status).toBe("Researching 1/7: LinkedIn profile found");
    expect(found.screen).toEqual(HOME);
  });

  test("shows the identity line when the brief is staged, and later progress cannot undo it", () => {
    const ready = receive(sent, { type: "brief_staged", stageId: "s1", staged: TIM });
    expect(rows(ready)).toEqual([
      { text: TIM_TEXT, status: "Ready: Tim Cook \u2014 CEO at Apple", tone: "ready" },
    ]);
    expect(receive(ready, progress("writing", "done", "Brief ready"))).toEqual(ready);
  });

  test("a failed stage says why", () => {
    const failed = receive(sent, {
      type: "stage_failed",
      stageId: "s1",
      message: "Did not catch that",
    });
    expect(rows(failed)).toEqual([
      { text: TIM_TEXT, status: "Failed: Did not catch that", tone: "failed" },
    ]);
  });

  test("a message for a sentence the phone does not list changes nothing", () => {
    expect(receive(sent, { type: "stage_failed", stageId: "other", message: "x" })).toEqual(sent);
  });

  test.each(["offline", "unpaired"] as const)(
    "going %s fails what was still running and keeps what was ready",
    (status) => {
      const two = stage(
        receive(sent, { type: "brief_staged", stageId: "s1", staged: TIM }),
        "Bob",
        "s2",
      ).state;
      const lost = step(two, { type: "link", status }).state;
      expect(lost.staging.map((entry: Staging) => [entry.stageId, entry.status.kind])).toEqual([
        ["s2", "failed"],
        ["s1", "ready"],
      ]);
      expect(rows(lost)[0]?.status).toBe(`Failed: ${LOST_LINK}`);
    },
  );
});

describe("ready briefs on the phone", () => {
  test("list each staged brief's identity line and goal, newest first", () => {
    const radar = {
      ...RADAR,
      staged: [TIM, { ...TIM, briefId: "brief-bob", name: "Bob", goal: "" }],
    };
    expect(readyRows(radar)).toEqual([
      {
        briefId: "brief-tim",
        identity: "Tim Cook \u2014 CEO at Apple",
        goal: "Goal: an internship",
      },
      { briefId: "brief-bob", identity: "Bob \u2014 CEO at Apple", goal: "No goal given" },
    ]);
    expect(readyRows(RADAR)).toEqual([]);
  });
});
