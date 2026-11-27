import { type ContactDossier, ContactDossierSchema } from "@backchannel/shared";
import { z } from "zod";
import type { Database } from "../db/database";
import type { StoreDeps } from "./deps";

export type ContactStore = {
  upsert(ownerUid: string, dossier: ContactDossier): void;
  search(ownerUid: string, query: string): ContactDossier[];
  listAll(ownerUid: string): ContactDossier[];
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
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0 && !FILLER_WORDS.has(word));
}

function matchesSearch(dossier: ContactDossier, terms: readonly string[]): boolean {
  const fields = [dossier.name, dossier.company].map((field) => field.toLowerCase());
  return terms.every((term) => fields.some((field) => field.includes(term)));
}

export function createContactStore(db: Database, deps: StoreDeps): ContactStore {
  const upsertRow = db.prepare(`
    INSERT INTO contacts (id, owner_uid, name, company, dossier_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_uid, id) DO UPDATE SET
      name = excluded.name,
      company = excluded.company,
      dossier_json = excluded.dossier_json,
      updated_at = excluded.updated_at
  `);
  const selectByOwner = db.prepare(
    "SELECT dossier_json FROM contacts WHERE owner_uid = ? ORDER BY name COLLATE NOCASE, id",
  );

  return {
    upsert(ownerUid, dossier) {
      upsertRow.run(
        dossier.id,
        ownerUid,
        dossier.name,
        dossier.company,
        JSON.stringify(dossier),
        deps.now().toISOString(),
      );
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
  };
}
