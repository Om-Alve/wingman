import { type ContactDossier, ContactDossierSchema, normalizeHandle } from "@backchannel/shared";
import { z } from "zod";
import type { Database } from "../db/database";
import type { StoreDeps } from "./deps";

export type ContactStore = {
  upsert(ownerUid: string, dossier: ContactDossier): void;
  getById(ownerUid: string, id: string): ContactDossier | null;
  findByHandle(ownerUid: string, handle: string): ContactDossier | null;
  search(ownerUid: string, query: string): ContactDossier[];
  listAll(ownerUid: string): ContactDossier[];
  remove(ownerUid: string, id: string): boolean;
};

const SEARCH_LIMIT = 5;
const FILLER_WORDS = new Set(["from", "at", "of", "the"]);

const DossierRowSchema = z.object({ dossier_json: z.string() });

function parseDossierRow(row: unknown): ContactDossier {
  return ContactDossierSchema.parse(JSON.parse(DossierRowSchema.parse(row).dossier_json));
}

function searchTerms(query: string): string[] {
  return query
    .split(/\s+/)
    .map((word) => word.replace(/^@/, "").toLowerCase())
    .filter((word) => word.length > 0 && !FILLER_WORDS.has(word));
}

function matchesSearch(dossier: ContactDossier, terms: readonly string[]): boolean {
  const fields = [dossier.name, dossier.company, dossier.telegramHandle ?? ""].map((field) =>
    field.toLowerCase(),
  );
  return terms.every((term) => fields.some((field) => field.includes(term)));
}

export function createContactStore(db: Database, deps: StoreDeps): ContactStore {
  const upsertRow = db.prepare(`
    INSERT INTO contacts (id, owner_uid, name, company, telegram_handle, email, dossier_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_uid, id) DO UPDATE SET
      name = excluded.name,
      company = excluded.company,
      telegram_handle = excluded.telegram_handle,
      email = excluded.email,
      dossier_json = excluded.dossier_json,
      updated_at = excluded.updated_at
  `);
  const selectById = db.prepare("SELECT dossier_json FROM contacts WHERE owner_uid = ? AND id = ?");
  const selectByHandle = db.prepare(
    "SELECT dossier_json FROM contacts WHERE owner_uid = ? AND telegram_handle = ? LIMIT 1",
  );
  const selectByOwner = db.prepare(
    "SELECT dossier_json FROM contacts WHERE owner_uid = ? ORDER BY name COLLATE NOCASE, id",
  );
  const deleteRow = db.prepare("DELETE FROM contacts WHERE owner_uid = ? AND id = ?");

  return {
    upsert(ownerUid, dossier) {
      upsertRow.run(
        dossier.id,
        ownerUid,
        dossier.name,
        dossier.company,
        dossier.telegramHandle === undefined ? null : normalizeHandle(dossier.telegramHandle),
        dossier.email ?? null,
        JSON.stringify(dossier),
        deps.now().toISOString(),
      );
    },

    getById(ownerUid, id) {
      const row = selectById.get(ownerUid, id);
      return row === undefined ? null : parseDossierRow(row);
    },

    findByHandle(ownerUid, handle) {
      const row = selectByHandle.get(ownerUid, normalizeHandle(handle));
      return row === undefined ? null : parseDossierRow(row);
    },

    search(ownerUid, query) {
      const terms = searchTerms(query);
      if (terms.length === 0) return [];
      return selectByOwner
        .all(ownerUid)
        .map(parseDossierRow)
        .filter((dossier) => matchesSearch(dossier, terms))
        .slice(0, SEARCH_LIMIT);
    },

    listAll(ownerUid) {
      return selectByOwner.all(ownerUid).map(parseDossierRow);
    },

    remove(ownerUid, id) {
      return Number(deleteRow.run(ownerUid, id).changes) > 0;
    },
  };
}
