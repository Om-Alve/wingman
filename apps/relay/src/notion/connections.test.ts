import { beforeEach, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { type FakeDeps, fakeDeps } from "../testing";
import {
  type ConnectionStore,
  createConnectionStore,
  type NotionConnection,
  STATE_TTL_MS,
} from "./connections";
import { createSealer } from "./seal";

const CONNECTION: NotionConnection = {
  accessToken: "at_secret",
  refreshToken: "rt_secret",
  workspaceName: "Ada's Notion",
  profilePageId: "page_profile",
  profileUrl: "https://www.notion.so/page_profile",
  playbookPageId: "page_playbook",
  conversationsDataSourceId: "ds_conversations",
  peopleDataSourceId: "ds_people",
};

let db: Database;
let deps: FakeDeps;
let store: ConnectionStore;

const storeWith = (key: number) =>
  createConnectionStore(db, { ...deps, sealer: createSealer(Buffer.alloc(32, key)) });

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-29T10:00:00.000Z", {
    ids: ["u_ada", "u_bo"],
    tokens: ["tok_ada", "tok_bo", "state_1", "state_2"],
  });
  const pairing = createPairing(db, deps);
  pairing.signUp("Ada");
  pairing.signUp("Bo");
  store = storeWith(1);
});

test("a saved connection is read back for its wearer only, and the database holds no token", () => {
  store.save("u_ada", CONNECTION);
  expect(store.get("u_ada")).toEqual({ connection: CONNECTION, expired: false });
  expect(store.get("u_bo")).toBeNull();
  const rows = JSON.stringify(db.prepare("SELECT * FROM notion_connections").all());
  expect(rows).not.toContain("at_secret");
  expect(rows).not.toContain("rt_secret");
});

test("an expired connection stays until it is saved again or removed", () => {
  store.save("u_ada", CONNECTION);
  store.markExpired("u_ada");
  expect(store.get("u_ada")?.expired).toBe(true);
  store.save("u_ada", { ...CONNECTION, accessToken: "at_new" });
  expect(store.get("u_ada")).toEqual({
    connection: { ...CONNECTION, accessToken: "at_new" },
    expired: false,
  });
  store.remove("u_ada");
  expect(store.get("u_ada")).toBeNull();
});

test("a connection sealed with another key counts as none", () => {
  store.save("u_ada", CONNECTION);
  expect(storeWith(2).get("u_ada")).toBeNull();
});

test("a state names its wearer once, within ten minutes, and is kept only as a hash", () => {
  const first = store.issueState("u_ada");
  expect(first).toBe("state_1");
  expect(JSON.stringify(db.prepare("SELECT * FROM notion_states").all())).not.toContain(first);
  expect(store.redeemState("unknown")).toBeNull();
  expect(store.redeemState(first)).toBe("u_ada");
  expect(store.redeemState(first)).toBeNull();

  const late = store.issueState("u_bo");
  deps.advance(STATE_TTL_MS + 1);
  expect(store.redeemState(late)).toBeNull();
});
