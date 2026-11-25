import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { type ContactStore, createContactStore } from "./contacts";
import { ALEX, BORIS, ELENA, fakeDeps } from "./fixtures";

const OWNER = "u_owner";
const OTHER = "u_other";

let db: Database;
let store: ContactStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  store = createContactStore(db, fakeDeps("2026-11-25T10:00:00.000Z"));
  store.upsert(OWNER, ELENA);
  store.upsert(OWNER, ALEX);
});

describe("contact store", () => {
  test("upsert then getById round-trips the dossier", () => {
    expect(store.getById(OWNER, "c_elena")).toEqual({
      id: "c_elena",
      name: "Elena Volkova",
      company: "TonX",
      role: "Head of Partnerships",
      telegramHandle: "elena_tonx",
      email: "elena@tonx.io",
      lastTouchpoint: "Met at TOKEN2049 Dubai",
      mutuals: ["Alex Chen"],
      hooks: ["Hiring a growth lead"],
      touchpoints: ["2026-10-02 coffee in Dubai"],
      sources: ["telegram", "notion"],
    });
  });

  test("getById returns null for an unknown id", () => {
    expect(store.getById(OWNER, "c_nobody")).toBeNull();
  });

  test("a second upsert replaces the row in place", () => {
    store.upsert(OWNER, { ...ELENA, company: "TonX Foundation" });
    expect(store.getById(OWNER, "c_elena")?.company).toBe("TonX Foundation");
    expect(
      db
        .prepare("SELECT company FROM contacts WHERE owner_uid = ? AND id = ?")
        .all(OWNER, "c_elena"),
    ).toEqual([{ company: "TonX Foundation" }]);
  });

  test("findByHandle normalises whitespace, @ and case", () => {
    expect(store.findByHandle(OWNER, " @ELENA_TONX ")?.id).toBe("c_elena");
    expect(store.findByHandle(OWNER, "nobody")).toBeNull();
  });

  test.each([
    ["Elena from TonX", ["c_elena"]],
    ["elena", ["c_elena"]],
    ["tonx", ["c_elena"]],
    ["@alexchen", ["c_alex"]],
    ["the Alex of Lumen", ["c_alex"]],
    ["zzz", []],
    ["elena zzz", []],
    ["   ", []],
  ])("search(%j)", (query, ids) => {
    expect(store.search(OWNER, query).map((dossier) => dossier.id)).toEqual(ids);
  });

  test("search orders by name and returns at most 5", () => {
    store.upsert(OWNER, BORIS);
    for (const n of [1, 2, 3, 4]) {
      store.upsert(OWNER, { ...BORIS, id: `c_t${n}`, name: `Zed ${n}` });
    }
    expect(store.search(OWNER, "tonx").map((dossier) => dossier.name)).toEqual([
      "Boris Ivanov",
      "Elena Volkova",
      "Zed 1",
      "Zed 2",
      "Zed 3",
    ]);
  });

  test("another owner's contacts are never returned", () => {
    store.upsert(OTHER, BORIS);
    store.upsert(OTHER, { ...ELENA, name: "Elena Other" });

    expect(store.getById(OWNER, "c_boris")).toBeNull();
    expect(store.getById(OWNER, "c_elena")?.name).toBe("Elena Volkova");
    expect(store.getById(OTHER, "c_elena")?.name).toBe("Elena Other");
    expect(store.findByHandle(OWNER, "elena_tonx")?.name).toBe("Elena Volkova");
    expect(store.search(OWNER, "tonx").map((dossier) => dossier.name)).toEqual(["Elena Volkova"]);
    expect(store.search("u_stranger", "elena")).toEqual([]);
  });
});
