import type { ActionPlan } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { createIntroStore, type IntroStore } from "./intros";
import { createPlanStore, type PlanStore } from "./plans";

const UID = "u_wearer";
const OTHER = "u_other";

const PLAN: ActionPlan = {
  id: "p_1",
  kind: "WARM_INTRO",
  title: "Intro Elena -> Alex",
  items: [
    {
      id: "tg_opt_in",
      enabled: true,
      action: { kind: "TG_OPT_IN", to: "alexchen", text: "Want an intro?" },
    },
    {
      id: "notion_log",
      enabled: false,
      action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
    },
  ],
};

let db: Database;
let intros: IntroStore;
let plans: PlanStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z", { ids: ["i_1"] });
  intros = createIntroStore(db, deps);
  plans = createPlanStore(db, deps);
});

function draftIntro(): string {
  return intros.createDraft({ requesterUid: UID, personA: ELENA, personB: ALEX, context: "x" }).id;
}

describe("plan store", () => {
  test("save then get round-trips the plan with its intro", () => {
    const introId = draftIntro();
    plans.save({ uid: UID, introId, plan: PLAN });
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: "i_1",
      contactId: null,
      executedAt: null,
    });
    expect(db.prepare("SELECT created_at FROM plans WHERE id = 'p_1'").get()).toEqual({
      created_at: "2026-11-25T09:00:00.000Z",
    });
  });

  test("a plan without an intro round-trips with a null intro id", () => {
    plans.save({ uid: UID, introId: null, plan: PLAN });
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: null,
      contactId: null,
      executedAt: null,
    });
  });

  test("a plan with a contact returns the contact id from get and claimForExecution", () => {
    plans.save({ uid: UID, introId: null, contactId: "elena-volkova", plan: PLAN });
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: null,
      contactId: "elena-volkova",
      executedAt: null,
    });
    expect(plans.claimForExecution(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: null,
      contactId: "elena-volkova",
    });
  });

  test("get returns null for an unknown plan and for another uid's plan", () => {
    plans.save({ uid: UID, introId: null, plan: PLAN });
    expect(plans.get(UID, "p_missing")).toBeNull();
    expect(plans.get(OTHER, "p_1")).toBeNull();
  });

  test("findByIntro returns the intro's plan and null for an intro without one", () => {
    plans.save({ uid: UID, introId: draftIntro(), plan: PLAN });
    expect(plans.findByIntro("i_1")).toEqual({
      plan: PLAN,
      introId: "i_1",
      contactId: null,
      executedAt: null,
    });
    expect(plans.findByIntro("i_missing")).toBeNull();
  });

  test("discard deletes the plan and returns its intro id", () => {
    plans.save({ uid: UID, introId: draftIntro(), plan: PLAN });
    expect(plans.discard(UID, "p_1")).toEqual({ introId: "i_1" });
    expect(plans.get(UID, "p_1")).toBeNull();
    expect(plans.discard(UID, "p_1")).toBeNull();
  });

  test("discard refuses another uid's plan", () => {
    plans.save({ uid: UID, introId: null, plan: PLAN });
    expect(plans.discard(OTHER, "p_1")).toBeNull();
    expect(plans.get(UID, "p_1")?.plan).toEqual(PLAN);
  });

  test("discard refuses an executed plan", () => {
    plans.save({ uid: UID, introId: draftIntro(), plan: PLAN });
    db.prepare("UPDATE plans SET executed_at = ? WHERE id = ?").run(
      "2026-11-25T09:05:00.000Z",
      "p_1",
    );
    expect(plans.discard(UID, "p_1")).toBeNull();
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: "i_1",
      contactId: null,
      executedAt: "2026-11-25T09:05:00.000Z",
    });
  });

  test("claimForExecution returns the plan once and marks it executed", () => {
    plans.save({ uid: UID, introId: draftIntro(), plan: PLAN });
    expect(plans.claimForExecution(UID, "p_1")).toEqual({
      plan: PLAN,
      introId: "i_1",
      contactId: null,
    });
    expect(plans.claimForExecution(UID, "p_1")).toBe("already_executed");
    expect(plans.get(UID, "p_1")?.executedAt).toBe("2026-11-25T09:00:00.000Z");
    expect(plans.discard(UID, "p_1")).toBeNull();
  });

  test("claimForExecution refuses an unknown plan and another uid's plan", () => {
    plans.save({ uid: UID, introId: null, plan: PLAN });
    expect(plans.claimForExecution(UID, "p_missing")).toBe("not_found");
    expect(plans.claimForExecution(OTHER, "p_1")).toBe("not_found");
    expect(plans.get(UID, "p_1")?.executedAt).toBeNull();
  });

  test("deleting the intro deletes its plan", () => {
    plans.save({ uid: UID, introId: draftIntro(), plan: PLAN });
    intros.discardDraft("i_1");
    expect(plans.get(UID, "p_1")).toBeNull();
  });
});
