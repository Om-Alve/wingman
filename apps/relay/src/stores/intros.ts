import {
  type ContactDossier,
  type IntroEvent,
  type IntroRejection,
  IntroStatusSchema,
  type IntroSummary,
  summarizeIntro,
  transitionIntro,
  type WarmIntroRequest,
  WarmIntroRequestSchema,
} from "@backchannel/shared";
import { z } from "zod";
import { type Database, transaction } from "../db/database";
import type { StoreDeps } from "./deps";

export type IntroPatch = { telegramMessageId?: number; notionRowId?: string };

export type ApplyResult =
  | { ok: true; intro: WarmIntroRequest; changed: boolean }
  | { ok: false; reason: IntroRejection | "not_found" };

export type RadarCounts = { pending: IntroSummary[]; connectedToday: number };

export type IntroStore = {
  createDraft(input: {
    requesterUid: string;
    personA: ContactDossier;
    personB: ContactDossier;
    context: string;
  }): WarmIntroRequest;
  get(id: string): WarmIntroRequest | null;
  summary(id: string): IntroSummary | null;
  apply(id: string, event: IntroEvent, patch?: IntroPatch): ApplyResult;
  discardDraft(id: string): boolean;
  setNotionRow(id: string, notionRowId: string): boolean;
  radarCounts(requesterUid: string, dayStartIso: string): RadarCounts;
  countByRequester(requesterUid: string): number;
  listByRequester(requesterUid: string): IntroSummary[];
};

const IntroRowSchema = z.object({
  id: z.string(),
  requester_uid: z.string(),
  person_a_json: z.string(),
  person_b_json: z.string(),
  context: z.string(),
  status: IntroStatusSchema,
  telegram_message_id: z.number().int().nullable(),
  notion_row_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const CountRowSchema = z.object({ count: z.number() });

type StoredIntro = { intro: WarmIntroRequest; updatedAt: string };

function parseIntroRow(raw: unknown): StoredIntro {
  const row = IntroRowSchema.parse(raw);
  const intro = WarmIntroRequestSchema.parse({
    id: row.id,
    requesterUid: row.requester_uid,
    personA: JSON.parse(row.person_a_json),
    personB: JSON.parse(row.person_b_json),
    context: row.context,
    status: row.status,
    ...(row.telegram_message_id === null ? {} : { telegramMessageId: row.telegram_message_id }),
    ...(row.notion_row_id === null ? {} : { notionRowId: row.notion_row_id }),
    createdAt: row.created_at,
  });
  return { intro, updatedAt: row.updated_at };
}

function isEmptyPatch(patch: IntroPatch): boolean {
  return patch.telegramMessageId === undefined && patch.notionRowId === undefined;
}

export function createIntroStore(db: Database, deps: StoreDeps): IntroStore {
  const insertRow = db.prepare(`
    INSERT INTO intros (id, requester_uid, person_a_json, person_b_json, context, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?)
  `);
  const selectById = db.prepare("SELECT * FROM intros WHERE id = ?");
  const updateStatus = db.prepare("UPDATE intros SET status = ?, updated_at = ? WHERE id = ?");
  const updatePatch = db.prepare(`
    UPDATE intros SET
      telegram_message_id = COALESCE(?, telegram_message_id),
      notion_row_id = COALESCE(?, notion_row_id)
    WHERE id = ?
  `);
  const updateNotionRow = db.prepare("UPDATE intros SET notion_row_id = ? WHERE id = ?");
  const deleteDraft = db.prepare("DELETE FROM intros WHERE id = ? AND status = 'DRAFT'");
  const selectPending = db.prepare(`
    SELECT * FROM intros WHERE requester_uid = ? AND status = 'PENDING_OPT_IN'
    ORDER BY updated_at DESC, id
  `);
  const countConnectedSince = db.prepare(`
    SELECT COUNT(*) AS count FROM intros
    WHERE requester_uid = ? AND status = 'CONNECTED' AND updated_at >= ?
  `);

  const countByRequester = db.prepare(
    "SELECT COUNT(*) AS count FROM intros WHERE requester_uid = ?",
  );
  const selectByRequester = db.prepare(
    "SELECT * FROM intros WHERE requester_uid = ? ORDER BY updated_at DESC, id",
  );

  const summarizeRow = (row: unknown): IntroSummary => {
    const { intro, updatedAt } = parseIntroRow(row);
    return summarizeIntro(intro, updatedAt);
  };

  const read = (id: string): StoredIntro | null => {
    const row = selectById.get(id);
    return row === undefined ? null : parseIntroRow(row);
  };

  return {
    createDraft({ requesterUid, personA, personB, context }) {
      const id = deps.newId();
      const createdAt = deps.now().toISOString();
      insertRow.run(
        id,
        requesterUid,
        JSON.stringify(personA),
        JSON.stringify(personB),
        context,
        createdAt,
        createdAt,
      );
      return { id, requesterUid, personA, personB, context, status: "DRAFT", createdAt };
    },

    get(id) {
      return read(id)?.intro ?? null;
    },

    summary(id) {
      const stored = read(id);
      return stored === null ? null : summarizeIntro(stored.intro, stored.updatedAt);
    },

    apply(id, event, patch = {}) {
      return transaction(db, (): ApplyResult => {
        const stored = read(id);
        if (stored === null) return { ok: false, reason: "not_found" };
        const next = transitionIntro(stored.intro.status, event);
        if (!next.ok) return { ok: false, reason: next.reason };
        if (next.changed) updateStatus.run(next.status, deps.now().toISOString(), id);
        if (!isEmptyPatch(patch)) {
          updatePatch.run(patch.telegramMessageId ?? null, patch.notionRowId ?? null, id);
        }
        const intro: WarmIntroRequest = {
          ...stored.intro,
          status: next.status,
          ...(patch.telegramMessageId === undefined
            ? {}
            : { telegramMessageId: patch.telegramMessageId }),
          ...(patch.notionRowId === undefined ? {} : { notionRowId: patch.notionRowId }),
        };
        return { ok: true, intro, changed: next.changed };
      });
    },

    discardDraft(id) {
      return Number(deleteDraft.run(id).changes) > 0;
    },

    setNotionRow(id, notionRowId) {
      return Number(updateNotionRow.run(notionRowId, id).changes) > 0;
    },

    radarCounts(requesterUid, dayStartIso) {
      const pending = selectPending.all(requesterUid).map(summarizeRow);
      const since = new Date(dayStartIso).toISOString();
      const counted = CountRowSchema.parse(countConnectedSince.get(requesterUid, since));
      return { pending, connectedToday: counted.count };
    },

    countByRequester(requesterUid) {
      return CountRowSchema.parse(countByRequester.get(requesterUid)).count;
    },

    listByRequester(requesterUid) {
      return selectByRequester.all(requesterUid).map(summarizeRow);
    },
  };
}
