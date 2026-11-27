import { type Brief, BriefSchema } from "@backchannel/shared";
import { z } from "zod";
import type { Database } from "../db/database";

export type BriefStore = {
  save(uid: string, brief: Brief): void;
  get(uid: string, briefId: string): Brief | null;
};

const BriefRowSchema = z.object({ brief_json: z.string() });

export function createBriefStore(db: Database): BriefStore {
  // A brief is saved again when its prepared answers arrive.
  const saveRow = db.prepare(
    `INSERT INTO briefs (id, uid, brief_json, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET brief_json = excluded.brief_json WHERE briefs.uid = excluded.uid`,
  );
  const selectRow = db.prepare("SELECT brief_json FROM briefs WHERE uid = ? AND id = ?");

  return {
    save(uid, brief) {
      saveRow.run(brief.id, uid, JSON.stringify(brief), brief.createdAt);
    },

    get(uid, briefId) {
      const row = selectRow.get(uid, briefId);
      if (row === undefined) return null;
      return BriefSchema.parse(JSON.parse(BriefRowSchema.parse(row).brief_json));
    },
  };
}
