import { type ContactDossier, FIXTURE_CONTACTS } from "@backchannel/shared";
import type { ContactStore } from "../stores/contacts";
import type { IntroStore } from "../stores/intros";

export type SeedDeps = { contacts: ContactStore; intros: IntroStore };

export function fixtureContact(id: string): ContactDossier {
  const found = FIXTURE_CONTACTS.find((contact) => contact.id === id);
  if (found === undefined) throw new Error(`No fixture contact with id ${id}`);
  return found;
}

export function seedDemo({ contacts, intros }: SeedDeps, uid: string): void {
  for (const contact of FIXTURE_CONTACTS) contacts.upsert(uid, contact);
  if (intros.countByRequester(uid) > 0) return;

  const elena = fixtureContact("elena-volkova");
  const alex = fixtureContact("alex-chen");
  const demoIntros = [
    { personA: elena, personB: alex, context: "G2 distribution" },
    { personA: alex, personB: elena, context: "Demo Day slot" },
  ];
  for (const intro of demoIntros) {
    const draft = intros.createDraft({ requesterUid: uid, ...intro });
    intros.apply(draft.id, { type: "send" });
  }
}
