import { type ActionPlan, ActionPlanSchema } from "@backchannel/shared";
import { z } from "zod";
import { type Database, transaction } from "../db/database";
import type { StoreDeps } from "./deps";

export type StoredPlan = {
  plan: ActionPlan;
  contactId: string | null;
  executedAt: string | null;
};

export type ClaimedPlan = { plan: ActionPlan; contactId: string | null };

export type PlanStore = {
  save(input: { uid: string; contactId?: string; plan: ActionPlan }): void;
  get(uid: string, planId: string): StoredPlan | null;
  // False when there was no unexecuted plan to discard.
  discard(uid: string, planId: string): boolean;
  claimForExecution(uid: string, planId: string): ClaimedPlan | "not_found" | "already_executed";
};

const PlanRowSchema = z.object({
  plan_json: z.string(),
  contact_id: z.string().nullable(),
  executed_at: z.string().nullable(),
});

function parsePlanRow(raw: unknown): StoredPlan {
  const row = PlanRowSchema.parse(raw);
  return {
    plan: ActionPlanSchema.parse(JSON.parse(row.plan_json)),
    contactId: row.contact_id,
    executedAt: row.executed_at,
  };
}

export function createPlanStore(db: Database, deps: Pick<StoreDeps, "now">): PlanStore {
  const insertRow = db.prepare(
    "INSERT INTO plans (id, uid, contact_id, plan_json, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const selectRow = db.prepare(
    "SELECT plan_json, contact_id, executed_at FROM plans WHERE uid = ? AND id = ?",
  );
  const deleteUnexecuted = db.prepare(
    "DELETE FROM plans WHERE uid = ? AND id = ? AND executed_at IS NULL",
  );
  const markExecuted = db.prepare("UPDATE plans SET executed_at = ? WHERE uid = ? AND id = ?");

  const get = (uid: string, planId: string): StoredPlan | null => {
    const row = selectRow.get(uid, planId);
    return row === undefined ? null : parsePlanRow(row);
  };

  return {
    save({ uid, contactId, plan }) {
      insertRow.run(
        plan.id,
        uid,
        contactId ?? null,
        JSON.stringify(plan),
        deps.now().toISOString(),
      );
    },

    get,

    discard(uid, planId) {
      return Number(deleteUnexecuted.run(uid, planId).changes) > 0;
    },

    claimForExecution(uid, planId) {
      return transaction(db, () => {
        const stored = get(uid, planId);
        if (stored === null) return "not_found";
        if (stored.executedAt !== null) return "already_executed";
        markExecuted.run(deps.now().toISOString(), uid, planId);
        return { plan: stored.plan, contactId: stored.contactId };
      });
    },
  };
}
