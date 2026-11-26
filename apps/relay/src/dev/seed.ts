import { type ContactDossier, FIXTURE_CONTACTS } from "@backchannel/shared";
import type { ContactStore } from "../stores/contacts";

export type SeedDeps = { contacts: ContactStore };

export function fixtureContact(id: string): ContactDossier {
  const found = FIXTURE_CONTACTS.find((contact) => contact.id === id);
  if (found === undefined) throw new Error(`No fixture contact with id ${id}`);
  return found;
}

export function seedDemo({ contacts }: SeedDeps, uid: string): void {
  for (const contact of FIXTURE_CONTACTS) contacts.upsert(uid, contact);
}
