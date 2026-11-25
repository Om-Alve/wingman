import { type ActionPlan, ActionPlanSchema } from "@backchannel/shared";
import { z } from "zod";
import { type Database, transaction } from "../db/database";
import type { StoreDeps } from "./deps";

export type StoredPlan = {
  plan: ActionPlan;
  introId: string | null;
  contactId: string | null;
  executedAt: string | null;
};

export type ClaimedPlan = { plan: ActionPlan; introId: string | null; contactId: string | null };

export type PlanStore = {
  save(input: { uid: string; introId: string | null; contactId?: string; plan: ActionPlan }): void;
  get(uid: string, planId: string): StoredPlan | null;
  findByIntro(introId: string): StoredPlan | null;
  discard(uid: string, planId: string): { introId: string | null } | null;
  claimForExecution(uid: string, planId: string): ClaimedPlan | "not_found" | "already_executed";
};

const PlanRowSchema = z.object({
  plan_json: z.string(),
  intro_id: z.string().nullable(),
  contact_id: z.string().nullable(),
  executed_at: z.string().nullable(),
});

const DiscardedRowSchema = z.object({ intro_id: z.string().nullable() });

function parsePlanRow(raw: unknown): StoredPlan {
  const row = PlanRowSchema.parse(raw);
  return {
    plan: ActionPlanSchema.parse(JSON.parse(row.plan_json)),
    introId: row.intro_id,
    contactId: row.contact_id,
    executedAt: row.executed_at,
  };
}

export function createPlanStore(db: Database, deps: Pick<StoreDeps, "now">): PlanStore {
  const insertRow = db.prepare(
    "INSERT INTO plans (id, uid, intro_id, contact_id, plan_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const selectRow = db.prepare(
    "SELECT plan_json, intro_id, contact_id, executed_at FROM plans WHERE uid = ? AND id = ?",
  );
  const selectByIntro = db.prepare(
    "SELECT plan_json, intro_id, contact_id, executed_at FROM plans WHERE intro_id = ? ORDER BY created_at, id LIMIT 1",
  );
  const deleteUnexecuted = db.prepare(
    "DELETE FROM plans WHERE uid = ? AND id = ? AND executed_at IS NULL RETURNING intro_id",
  );
  const markExecuted = db.prepare("UPDATE plans SET executed_at = ? WHERE uid = ? AND id = ?");

  const get = (uid: string, planId: string): StoredPlan | null => {
    const row = selectRow.get(uid, planId);
    return row === undefined ? null : parsePlanRow(row);
  };

  return {
    save({ uid, introId, contactId, plan }) {
      insertRow.run(
        plan.id,
        uid,
        introId,
        contactId ?? null,
        JSON.stringify(plan),
        deps.now().toISOString(),
      );
    },

    get,

    findByIntro(introId) {
      const row = selectByIntro.get(introId);
      return row === undefined ? null : parsePlanRow(row);
    },

    discard(uid, planId) {
      const row = deleteUnexecuted.get(uid, planId);
      return row === undefined ? null : { introId: DiscardedRowSchema.parse(row).intro_id };
    },

    claimForExecution(uid, planId) {
      return transaction(db, () => {
        const stored = get(uid, planId);
        if (stored === null) return "not_found";
        if (stored.executedAt !== null) return "already_executed";
        markExecuted.run(deps.now().toISOString(), uid, planId);
        return { plan: stored.plan, introId: stored.introId, contactId: stored.contactId };
      });
    },
  };
}
