import {
  type ConversationSummary,
  type Debrief,
  OutcomeSchema,
  RECENT_CONVERSATIONS_MAX,
} from "@backchannel/shared";
import { z } from "zod";
import type { Database } from "../db/database";

// What the relay keeps of a conversation: the debrief, never the transcript.
export type ConversationRecord = {
  uid: string;
  personName: string;
  company: string;
  goal: string;
  atIso: string;
  minutes: number;
  debrief: Debrief;
  notionUrl: string | null;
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
    INSERT INTO conversations (id, uid, person_name, company, goal, outcome, at, minutes, debrief_json, notion_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectRecent = db.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM conversations WHERE uid = ? ORDER BY at DESC, rowid DESC LIMIT ?`,
  );

  return {
    save({ uid, personName, company, goal, atIso, minutes, debrief, notionUrl }) {
      insertRow.run(
        debrief.conversationId,
        uid,
        personName,
        company,
        goal,
        debrief.outcome,
        atIso,
        minutes,
        JSON.stringify(debrief),
        notionUrl,
      );
    },

    recent: (uid) => selectRecent.all(uid, RECENT_CONVERSATIONS_MAX).map(summaryOf),
  };
}
