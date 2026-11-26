import { describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createContactStore } from "../stores/contacts";
import { fakeDeps } from "../testing";
import { fixtureContact, seedDemo } from "./seed";

function seeded() {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z");
  const stores = { contacts: createContactStore(db, deps) };
  const contacts = () => db.prepare("SELECT owner_uid, id FROM contacts ORDER BY id").all();
  return { stores, contacts };
}

describe("seedDemo", () => {
  test("seeds both fixture contacts", () => {
    const { stores, contacts } = seeded();
    seedDemo(stores, "demo");
    expect(contacts()).toEqual([
      { owner_uid: "demo", id: "alex-chen" },
      { owner_uid: "demo", id: "elena-volkova" },
    ]);
  });

  test("calling it twice leaves the same contact rows", () => {
    const { stores, contacts } = seeded();
    seedDemo(stores, "demo");
    const first = contacts();
    seedDemo(stores, "demo");
    expect(contacts()).toEqual(first);
    expect(first).toHaveLength(2);
  });

  test("fixtureContact throws for an id outside the shared fixtures", () => {
    expect(() => fixtureContact("nobody")).toThrow("No fixture contact with id nobody");
  });
});
