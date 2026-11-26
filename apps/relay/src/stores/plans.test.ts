import type { ActionPlan } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { fakeDeps } from "../testing";
import { createPlanStore, type PlanStore } from "./plans";

const UID = "u_wearer";
const OTHER = "u_other";

const PLAN: ActionPlan = {
  id: "p_1",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "tg_message",
      enabled: true,
      action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Great meeting you, Elena." },
    },
    {
      id: "notion_save",
      enabled: false,
      action: { kind: "NOTION_SAVE_CONTACT", name: "Elena Volkova", note: "send the deck" },
    },
  ],
};

let db: Database;
let plans: PlanStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  plans = createPlanStore(db, fakeDeps("2026-11-25T09:00:00.000Z"));
});

describe("plan store", () => {
  test("save then get round-trips the plan", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.get(UID, "p_1")).toEqual({ plan: PLAN, contactId: null, executedAt: null });
    expect(db.prepare("SELECT created_at FROM plans WHERE id = 'p_1'").get()).toEqual({
      created_at: "2026-11-25T09:00:00.000Z",
    });
  });

  test("a plan with a contact returns the contact id from get and claimForExecution", () => {
    plans.save({ uid: UID, contactId: "elena-volkova", plan: PLAN });
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      contactId: "elena-volkova",
      executedAt: null,
    });
    expect(plans.claimForExecution(UID, "p_1")).toEqual({
      plan: PLAN,
      contactId: "elena-volkova",
    });
  });

  test("get returns null for an unknown plan and for another uid's plan", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.get(UID, "p_missing")).toBeNull();
    expect(plans.get(OTHER, "p_1")).toBeNull();
  });

  test("discard deletes the plan once", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.discard(UID, "p_1")).toBe(true);
    expect(plans.get(UID, "p_1")).toBeNull();
    expect(plans.discard(UID, "p_1")).toBe(false);
  });

  test("discard refuses another uid's plan", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.discard(OTHER, "p_1")).toBe(false);
    expect(plans.get(UID, "p_1")?.plan).toEqual(PLAN);
  });

  test("discard refuses an executed plan", () => {
    plans.save({ uid: UID, plan: PLAN });
    db.prepare("UPDATE plans SET executed_at = ? WHERE id = ?").run(
      "2026-11-25T09:05:00.000Z",
      "p_1",
    );
    expect(plans.discard(UID, "p_1")).toBe(false);
    expect(plans.get(UID, "p_1")).toEqual({
      plan: PLAN,
      contactId: null,
      executedAt: "2026-11-25T09:05:00.000Z",
    });
  });

  test("claimForExecution returns the plan once and marks it executed", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.claimForExecution(UID, "p_1")).toEqual({ plan: PLAN, contactId: null });
    expect(plans.claimForExecution(UID, "p_1")).toBe("already_executed");
    expect(plans.get(UID, "p_1")?.executedAt).toBe("2026-11-25T09:00:00.000Z");
    expect(plans.discard(UID, "p_1")).toBe(false);
  });

  test("claimForExecution refuses an unknown plan and another uid's plan", () => {
    plans.save({ uid: UID, plan: PLAN });
    expect(plans.claimForExecution(UID, "p_missing")).toBe("not_found");
    expect(plans.claimForExecution(OTHER, "p_1")).toBe("not_found");
    expect(plans.get(UID, "p_1")?.executedAt).toBeNull();
  });
});
