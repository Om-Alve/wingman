import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ActionPlan, FIXTURE_DEBRIEF } from "@wingman/shared";
import { afterEach, describe, expect, test } from "vitest";
import { createPairing, hashToken } from "../pairing/pairing";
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

const EVERY_MIGRATION = MIGRATIONS.map((migration) => migration.id);
const TABLES = [
  "briefs",
  "contacts",
  "conversations",
  "devices",
  "lessons",
  "notion_connections",
  "notion_states",
  "pairing_codes",
  "plans",
  "schema_migrations",
  "telegram_chats",
  "telegram_codes",
  "usage",
  "users",
];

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
    expect(tableNames(db)).toEqual(TABLES);
    expect(appliedMigrationIds(db)).toEqual(EVERY_MIGRATION);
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
    expect(appliedMigrationIds(second)).toEqual(EVERY_MIGRATION);
    expect(second.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual({
      count: EVERY_MIGRATION.length,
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

  test("conversations keep only what the home screen lists, and no transcript", () => {
    const columns = open(":memory:")
      .prepare("SELECT name FROM pragma_table_info('conversations')")
      .all()
      .map((row) => row.name);
    expect(columns).toEqual(["id", "uid", "person_name", "company", "goal", "outcome", "at"]);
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
};

const DEBRIEF_PLAN: ActionPlan = {
  id: "p_debrief",
  kind: "DEBRIEF",
  title: "Debrief: Elena",
  items: [
    {
      id: "save_conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova - a Demo Day slot" },
    },
  ],
};

const TOKEN = "tok_before";
const AT = "2026-11-25T09:00:00.000Z";

// The database file as main left it before the Telegram removal: migrations 1 to 9, with a
// paired wearer signed in through the Mini App, a bot chat, a follow-up plan, and a saved talk.
function previousSchemaFile(): string {
  const path = tempDbPath();
  const before = MIGRATIONS.filter((migration) => migration.id <= 9);
  expect(before.map((migration) => migration.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  mkdirSync(dirname(path), { recursive: true });
  const old = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const migration of before) {
    old.exec(migration.sql);
    old
      .prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)")
      .run(migration.id, AT);
  }
  old
    .prepare(
      "INSERT INTO users (uid, name, telegram_user_id, telegram_handle, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("demo", "Om Alve", 42, "om_alve", AT);
  old
    .prepare("INSERT INTO devices (token_hash, uid, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(TOKEN), "demo", AT, AT);
  old
    .prepare("INSERT INTO pairing_codes (code, uid, expires_at, redeemed_at) VALUES (?, ?, ?, ?)")
    .run("482913", "demo", AT, AT);
  old
    .prepare(
      "INSERT INTO telegram_chats (telegram_user_id, chat_id, handle, first_name, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(42, 42, "om_alve", "Om", AT, AT);
  old
    .prepare(
      "INSERT INTO contacts (id, owner_uid, name, company, telegram_handle, email, dossier_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      ELENA.id,
      "demo",
      ELENA.name,
      ELENA.company,
      "elena_tonx",
      "elena@tonx.example",
      JSON.stringify({
        ...ELENA,
        telegramHandle: "elena_tonx",
        email: "elena@tonx.example",
        notionPageId: "person_1",
        sources: ["telegram", "notion"],
      }),
      AT,
    );
  const insertPlan = old.prepare(
    "INSERT INTO plans (id, uid, contact_id, plan_json, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  insertPlan.run("p_follow_up", "demo", ELENA.id, JSON.stringify(FOLLOW_UP_PLAN), AT);
  insertPlan.run("p_debrief", "demo", null, JSON.stringify(DEBRIEF_PLAN), AT);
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
      AT,
      4,
      JSON.stringify(FIXTURE_DEBRIEF),
      "https://www.notion.so/conv",
    );
  expect(tableNames(old)).toHaveLength(9);
  old.close();
  return path;
}

const columnsOf = (db: Database, table: string) =>
  db
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((row) => row.name);

describe("upgrading a database from before the Telegram removal", () => {
  test("drops what the bot, the Mini App, and follow-ups kept, and the coach loop reads the rest", () => {
    const db = open(previousSchemaFile());
    const deps = fakeDeps("2026-11-26T09:00:00.000Z");

    expect(appliedMigrationIds(db)).toEqual(EVERY_MIGRATION);
    expect(tableNames(db)).toEqual(TABLES);
    expect(columnsOf(db, "users")).toEqual(["uid", "name", "created_at", "profile"]);
    expect(columnsOf(db, "contacts")).toEqual([
      "id",
      "owner_uid",
      "name",
      "company",
      "dossier_json",
      "updated_at",
    ]);
    expect(columnsOf(db, "plans")).toEqual(["id", "uid", "plan_json", "created_at", "executed_at"]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    const pairing = createPairing(db, {
      ...deps,
      randomCode: () => "111111",
      randomToken: () => "t",
    });
    expect(pairing.authenticate(TOKEN)).toEqual({ uid: "demo" });
    expect(pairing.userName("demo")).toBe("Om Alve");
    expect(createConversationStore(db).recent("demo")).toEqual([
      {
        conversationId: "conv-elena-volkova",
        personName: "Elena Volkova",
        company: "TonX",
        goal: "get a Demo Day slot",
        outcome: "progress",
        atIso: AT,
      },
    ]);
    expect(createContactStore(db, deps).search("demo", "Elena")).toEqual([ELENA]);
    const plans = createPlanStore(db, deps);
    expect(plans.get("demo", "p_follow_up")).toBeNull();
    expect(plans.claimForExecution("demo", "p_debrief")).toEqual({ plan: DEBRIEF_PLAN });

    createConversationStore(db).save({
      conversationId: "conv-next",
      uid: "demo",
      personName: "Tim Cook",
      company: "Apple",
      goal: "an internship",
      outcome: "achieved",
      atIso: "2026-11-26T09:00:00.000Z",
    });
    expect(
      createConversationStore(db)
        .recent("demo")
        .map((talk) => talk.conversationId),
    ).toEqual(["conv-next", "conv-elena-volkova"]);
    expect(() =>
      db
        .prepare(
          "INSERT INTO devices (token_hash, uid, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
        )
        .run("hash", "ghost", AT, AT),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });
});
