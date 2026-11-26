import {
  type ConversationDetail,
  type ConversationSummary,
  type Debrief,
  DebriefSchema,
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
  list(uid: string): ConversationSummary[];
  recent(uid: string): ConversationSummary[];
  get(uid: string, conversationId: string): ConversationDetail | null;
};

const SummaryRowSchema = z.object({
  id: z.string(),
  person_name: z.string(),
  company: z.string(),
  goal: z.string(),
  outcome: OutcomeSchema,
  at: z.string(),
});

const DetailRowSchema = SummaryRowSchema.extend({
  minutes: z.number().int(),
  debrief_json: z.string(),
  notion_url: z.string().nullable(),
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
  const selectAll = db.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM conversations WHERE uid = ? ORDER BY at DESC, rowid DESC`,
  );
  const selectRecent = db.prepare(
    `SELECT ${SUMMARY_COLUMNS} FROM conversations WHERE uid = ? ORDER BY at DESC, rowid DESC LIMIT ?`,
  );
  const selectOne = db.prepare(
    `SELECT ${SUMMARY_COLUMNS}, minutes, debrief_json, notion_url FROM conversations WHERE uid = ? AND id = ?`,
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

    list: (uid) => selectAll.all(uid).map(summaryOf),

    recent: (uid) => selectRecent.all(uid, RECENT_CONVERSATIONS_MAX).map(summaryOf),

    get(uid, conversationId) {
      const raw = selectOne.get(uid, conversationId);
      if (raw === undefined) return null;
      const row = DetailRowSchema.parse(raw);
      return {
        summary: summaryOf(raw),
        minutes: row.minutes,
        debrief: DebriefSchema.parse(JSON.parse(row.debrief_json)),
        notionUrl: row.notion_url,
      };
    },
  };
}
