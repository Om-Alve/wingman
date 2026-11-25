import { describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createContactStore } from "../stores/contacts";
import { createIntroStore } from "../stores/intros";
import { fakeDeps } from "../testing";
import { fixtureContact, seedDemo } from "./seed";

function seeded() {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z");
  const stores = { contacts: createContactStore(db, deps), intros: createIntroStore(db, deps) };
  const counts = () => ({
    contacts: db.prepare("SELECT owner_uid, id FROM contacts ORDER BY id").all(),
    intros: db.prepare("SELECT requester_uid, context, status FROM intros ORDER BY context").all(),
  });
  return { stores, counts };
}

describe("seedDemo", () => {
  test("seeds both fixture contacts and two pending intros", () => {
    const { stores, counts } = seeded();
    seedDemo(stores, "demo");
    expect(counts()).toEqual({
      contacts: [
        { owner_uid: "demo", id: "alex-chen" },
        { owner_uid: "demo", id: "elena-volkova" },
      ],
      intros: [
        { requester_uid: "demo", context: "Demo Day slot", status: "PENDING_OPT_IN" },
        { requester_uid: "demo", context: "G2 distribution", status: "PENDING_OPT_IN" },
      ],
    });
  });

  test("calling it twice leaves the same contact and intro rows", () => {
    const { stores, counts } = seeded();
    seedDemo(stores, "demo");
    const first = counts();
    seedDemo(stores, "demo");
    expect(counts()).toEqual(first);
    expect(first.contacts).toHaveLength(2);
    expect(first.intros).toHaveLength(2);
  });

  test("a user who already has an intro gets contacts but no demo intros", () => {
    const { stores, counts } = seeded();
    const elena = fixtureContact("elena-volkova");
    stores.intros.createDraft({
      requesterUid: "demo",
      personA: elena,
      personB: elena,
      context: "x",
    });
    seedDemo(stores, "demo");
    expect(counts().contacts).toHaveLength(2);
    expect(counts().intros).toEqual([{ requester_uid: "demo", context: "x", status: "DRAFT" }]);
  });

  test("fixtureContact throws for an id outside the shared fixtures", () => {
    expect(() => fixtureContact("nobody")).toThrow("No fixture contact with id nobody");
  });
});
