import {
  type ConversationSummary,
  type Outcome,
  OutcomeSchema,
  RECENT_CONVERSATIONS_MAX,
} from "@backchannel/shared";
import { z } from "zod";
import type { Database } from "../db/database";

// What the home screen lists. Notion holds the debrief and the transcript.
export type ConversationRecord = {
  conversationId: string;
  uid: string;
  personName: string;
  company: string;
  goal: string;
  outcome: Outcome;
  atIso: string;
};

export type ConversationStore = {
  save(record: ConversationRecord): void;
  recent(uid: string): ConversationSummary[];
};

const SummaryRowSchema = z.object({
  id: z.string(),
  person_name: z.string(),
  company: z.string(),
  goal: z.string(),
  outcome: OutcomeSchema,
  at: z.string(),
});

function summaryOf(raw: unknown): ConversationSummary {
  const row = SummaryRowSchema.parse(raw);
  return {
    conversationId: row.id,
    personName: row.person_name,
    company: row.company,
    goal: row.goal,
    outcome: row.outcome,
    atIso: row.at,
  };
}

const SUMMARY_COLUMNS = "id, person_name, company, goal, outcome, at";

export function createConversationStore(db: Database): ConversationStore {
  const insertRow = db.prepare(`
    INSERT INTO conversations (id, uid, person_name, company, goal, outcome, at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const selectRecent = db.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM conversations WHERE uid = ? ORDER BY at DESC, rowid DESC LIMIT ?`,
  );

  return {
    save({ conversationId, uid, personName, company, goal, outcome, atIso }) {
      insertRow.run(conversationId, uid, personName, company, goal, outcome, atIso);
    },

    recent: (uid) => selectRecent.all(uid, RECENT_CONVERSATIONS_MAX).map(summaryOf),
  };
}
