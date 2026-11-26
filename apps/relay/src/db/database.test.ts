import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FIXTURE_DEBRIEF } from "@backchannel/shared";
import { afterEach, describe, expect, test } from "vitest";
import { createContactStore } from "../stores/contacts";
import { createConversationStore } from "../stores/conversations";
import { createPlanStore } from "../stores/plans";
import { ELENA, fakeDeps } from "../testing";
import { appliedMigrationIds, type Database, openDatabase } from "./database";
import { MIGRATIONS } from "./migrations";

const tempDirs: string[] = [];
const openDbs: Database[] = [];

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-db-"));
  tempDirs.push(dir);
  return join(dir, "nested", "relay.db");
}

function open(path: string): Database {
  const db = openDatabase(path);
  openDbs.push(db);
  return db;
}

function tableNames(db: Database): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

afterEach(() => {
  for (const db of openDbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("openDatabase", () => {
  test.each([":memory:", "file"])("migrates %s to the current schema", (kind) => {
    const db = open(kind === "file" ? tempDbPath() : ":memory:");
    expect(tableNames(db)).toEqual([
      "briefs",
      "contacts",
      "conversations",
      "devices",
      "pairing_codes",
      "plans",
      "schema_migrations",
      "telegram_chats",
      "users",
    ]);
    expect(appliedMigrationIds(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test("enables foreign keys", () => {
    expect(open(":memory:").prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  });

  test("uses WAL on a file and creates its parent directory", () => {
    expect(open(tempDbPath()).prepare("PRAGMA journal_mode").get()).toEqual({
      journal_mode: "wal",
    });
  });

  test("reopening the same file applies no migration twice", () => {
    const path = tempDbPath();
    const first = open(path);
    first
      .prepare(
        "INSERT INTO contacts (id, owner_uid, name, company, dossier_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run("c1", "u1", "Elena", "TonX", "{}", "2026-11-25T10:00:00.000Z");
    first.close();

    const second = open(path);
    expect(appliedMigrationIds(second)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(second.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual({
      count: 9,
    });
    expect(second.prepare("SELECT id FROM contacts").all()).toEqual([{ id: "c1" }]);
  });

  test("pairing codes and devices must belong to an existing user", () => {
    const db = open(":memory:");
    expect(() =>
      db
        .prepare("INSERT INTO pairing_codes (code, uid, expires_at) VALUES (?, ?, ?)")
        .run("123456", "ghost", "2026-11-25T10:10:00.000Z"),
    ).toThrow(/FOREIGN KEY constraint failed/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO devices (token_hash, uid, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
        )
        .run("hash", "ghost", "2026-11-25T10:00:00.000Z", "2026-11-25T10:00:00.000Z"),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  test("conversations have no transcript column", () => {
    const columns = open(":memory:")
      .prepare("SELECT name FROM pragma_table_info('conversations')")
      .all()
      .map((row) => row.name);
    expect(columns).toEqual([
      "id",
      "uid",
      "person_name",
      "company",
      "goal",
      "outcome",
      "at",
      "minutes",
      "debrief_json",
      "notion_url",
    ]);
  });
});

const FOLLOW_UP_PLAN = {
  id: "p_follow_up",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "notion_save",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONTACT", name: "Elena Volkova", note: "send the deck" },
    },
  ],
} as const;

// The database file as the previous commit left it: every migration before the last one applied.
function previousSchemaFile(): string {
  const path = tempDbPath();
  const before = MIGRATIONS.slice(0, -1);
  expect(before.map((migration) => migration.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  mkdirSync(dirname(path), { recursive: true });
  const old = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const migration of before) {
    old.exec(migration.sql);
    old
      .prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)")
      .run(migration.id, "2026-11-25T09:00:00.000Z");
  }
  const at = "2026-11-25T09:00:00.000Z";
  old
    .prepare(
      "INSERT INTO contacts (id, owner_uid, name, company, telegram_handle, dossier_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(ELENA.id, "demo", ELENA.name, ELENA.company, "elena_tonx", JSON.stringify(ELENA), at);
  const insertPlan = old.prepare(
    "INSERT INTO plans (id, uid, intro_id, contact_id, plan_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insertPlan.run("p_follow_up", "demo", null, ELENA.id, JSON.stringify(FOLLOW_UP_PLAN), at);
  // A plan of the removed kind pointed at a row of the dropped table.
  old.exec("PRAGMA foreign_keys = OFF");
  insertPlan.run("p_removed", "demo", "i_1", null, "{}", at);
  old
    .prepare(
      "INSERT INTO conversations (id, uid, person_name, company, goal, outcome, at, minutes, debrief_json, notion_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      FIXTURE_DEBRIEF.conversationId,
      "demo",
      "Elena Volkova",
      "TonX",
      "get a Demo Day slot",
      "progress",
      at,
      4,
      JSON.stringify(FIXTURE_DEBRIEF),
      null,
    );
  expect(tableNames(old)).toHaveLength(10);
  old.close();
  return path;
}

describe("upgrading a database from the previous commit", () => {
  test("drops the retired table and its plans, and keeps contacts, plans, and conversations", () => {
    const db = open(previousSchemaFile());
    const deps = fakeDeps("2026-11-26T09:00:00.000Z");

    expect(appliedMigrationIds(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tableNames(db)).toEqual([
      "briefs",
      "contacts",
      "conversations",
      "devices",
      "pairing_codes",
      "plans",
      "schema_migrations",
      "telegram_chats",
      "users",
    ]);
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('plans')")
        .all()
        .map((row) => row.name),
    ).toEqual(["id", "uid", "contact_id", "plan_json", "created_at", "executed_at"]);
    expect(db.prepare("SELECT id FROM plans").all()).toEqual([{ id: "p_follow_up" }]);

    expect(createContactStore(db, deps).findByHandle("demo", "elena_tonx")).toEqual(ELENA);
    const plans = createPlanStore(db, deps);
    expect(plans.get("demo", "p_follow_up")).toEqual({
      plan: FOLLOW_UP_PLAN,
      contactId: ELENA.id,
      executedAt: null,
    });
    expect(createConversationStore(db).recent("demo")).toEqual([
      {
        conversationId: "conv-elena-volkova",
        personName: "Elena Volkova",
        company: "TonX",
        goal: "get a Demo Day slot",
        outcome: "progress",
        atIso: "2026-11-25T09:00:00.000Z",
      },
    ]);

    plans.save({
      uid: "demo",
      plan: { ...FOLLOW_UP_PLAN, id: "p_new", items: [...FOLLOW_UP_PLAN.items] },
    });
    expect(plans.claimForExecution("demo", "p_new")).toMatchObject({ contactId: null });
  });
});
