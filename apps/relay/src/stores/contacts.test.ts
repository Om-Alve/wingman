import type { ContactDossier } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { type ContactStore, createContactStore } from "./contacts";

const BORIS: ContactDossier = {
  id: "c_boris",
  name: "Boris Ivanov",
  company: "TonX",
  lastTouchpoint: "Intro call",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["notion"],
};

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
    expect(store.getById(OWNER, "elena-volkova")).toEqual({
      id: "elena-volkova",
      name: "Elena Volkova",
      company: "TonX",
      role: "Head of Ecosystem",
      telegramHandle: "elena_tonx",
      note: "Prefers Telegram over email",
      lastTouchpoint: 'TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
      mutuals: ["alexchen", "maya"],
      hooks: ["Open ask: Demo Day slot"],
      touchpoints: [
        'TG Oct 18: "Loved the G2 demo video"',
        'Notion Sep 30: "Met at TOKEN2049 Singapore"',
      ],
      sources: ["telegram", "notion"],
    });
  });

  test("getById returns null for an unknown id", () => {
    expect(store.getById(OWNER, "c_nobody")).toBeNull();
  });

  test("a second upsert replaces the row in place", () => {
    store.upsert(OWNER, { ...ELENA, company: "TonX Foundation" });
    expect(store.getById(OWNER, "elena-volkova")?.company).toBe("TonX Foundation");
    expect(
      db
        .prepare("SELECT company FROM contacts WHERE owner_uid = ? AND id = ?")
        .all(OWNER, "elena-volkova"),
    ).toEqual([{ company: "TonX Foundation" }]);
  });

  test("findByHandle normalises whitespace, @ and case", () => {
    expect(store.findByHandle(OWNER, " @ELENA_TONX ")?.id).toBe("elena-volkova");
    expect(store.findByHandle(OWNER, "nobody")).toBeNull();
  });

  test.each([
    ["Elena from TonX", ["elena-volkova"]],
    ["elena", ["elena-volkova"]],
    ["tonx", ["elena-volkova"]],
    ["@alexchen", ["alex-chen"]],
    ["the Alex of Sequoia", ["alex-chen"]],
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

  test("listAll returns every contact of the owner ordered by name, with no limit", () => {
    store.upsert(OTHER, BORIS);
    for (const n of [1, 2, 3, 4, 5]) {
      store.upsert(OWNER, { ...BORIS, id: `c_t${n}`, name: `Zed ${n}` });
    }
    expect(store.listAll(OWNER).map((dossier) => dossier.name)).toEqual([
      "Alex Chen",
      "Elena Volkova",
      "Zed 1",
      "Zed 2",
      "Zed 3",
      "Zed 4",
      "Zed 5",
    ]);
    expect(store.listAll("u_stranger")).toEqual([]);
  });

  test("another owner's contacts are never returned", () => {
    store.upsert(OTHER, BORIS);
    store.upsert(OTHER, { ...ELENA, name: "Elena Other" });

    expect(store.getById(OWNER, "c_boris")).toBeNull();
    expect(store.getById(OWNER, "elena-volkova")?.name).toBe("Elena Volkova");
    expect(store.getById(OTHER, "elena-volkova")?.name).toBe("Elena Other");
    expect(store.findByHandle(OWNER, "elena_tonx")?.name).toBe("Elena Volkova");
    expect(store.search(OWNER, "tonx").map((dossier) => dossier.name)).toEqual(["Elena Volkova"]);
    expect(store.search("u_stranger", "elena")).toEqual([]);
  });

  test("remove deletes only the owner's row and reports whether one existed", () => {
    store.upsert(OTHER, ELENA);
    expect(store.remove(OWNER, "elena-volkova")).toBe(true);
    expect(store.remove(OWNER, "elena-volkova")).toBe(false);
    expect(store.remove(OWNER, "c_boris")).toBe(false);
    expect(store.listAll(OWNER).map((dossier) => dossier.id)).toEqual(["alex-chen"]);
    expect(store.listAll(OTHER).map((dossier) => dossier.id)).toEqual(["elena-volkova"]);
  });
});
