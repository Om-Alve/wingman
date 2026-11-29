import { beforeEach, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createPairing, cryptoRandom } from "../pairing/pairing";
import { type FakeDeps, fakeDeps } from "../testing";
import { type ChatStore, CODE_TTL_MS, createChatStore } from "./chats";

let db: Database;
let deps: FakeDeps;
let store: ChatStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-30T10:00:00.000Z", {
    ids: ["u_ada", "u_bo"],
    tokens: ["tok_ada", "tok_bo", "code_1", "code_2"],
  });
  const pairing = createPairing(db, deps);
  pairing.signUp("Ada");
  pairing.signUp("Bo");
  store = createChatStore(db, deps);
});

test("a code names its wearer once, within ten minutes, and is kept only as a hash", () => {
  const first = store.issueCode("u_ada");
  expect(first).toBe("code_1");
  expect(JSON.stringify(db.prepare("SELECT * FROM telegram_codes").all())).not.toContain(first);
  expect(store.redeem("unknown")).toBeNull();
  expect(store.redeem(first)).toBe("u_ada");
  expect(store.redeem(first)).toBeNull();

  const late = store.issueCode("u_bo");
  deps.advance(CODE_TTL_MS + 1);
  expect(store.redeem(late)).toBeNull();
});

test("a real code fits Telegram's start parameter", () => {
  const code = cryptoRandom.randomToken();
  expect(code).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

test("a connected chat is read back for its wearer only until forgotten", () => {
  store.connect("u_ada", "1001");
  expect(store.chatOf("u_ada")).toBe("1001");
  expect(store.chatOf("u_bo")).toBeNull();
  store.connect("u_ada", "1002");
  expect(store.chatOf("u_ada")).toBe("1002");
  store.forget("u_ada");
  expect(store.chatOf("u_ada")).toBeNull();
});
