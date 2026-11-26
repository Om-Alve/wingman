import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { appliedMigrationIds, type Database, openDatabase } from "./database";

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
      "intros",
      "pairing_codes",
      "plans",
      "schema_migrations",
      "telegram_chats",
      "users",
    ]);
    expect(appliedMigrationIds(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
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
    expect(appliedMigrationIds(second)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(second.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual({
      count: 8,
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

  test("the status CHECK constraint rejects an unknown intro status", () => {
    const db = open(":memory:");
    const insert = db.prepare(
      `INSERT INTO intros (id, requester_uid, person_a_json, person_b_json, context, status, created_at, updated_at)
       VALUES ('i1', 'u1', '{}', '{}', 'ctx', ?, '2026-11-25T10:00:00.000Z', '2026-11-25T10:00:00.000Z')`,
    );
    expect(() => insert.run("BOGUS")).toThrow(/CHECK constraint failed/);
    expect(db.prepare("SELECT COUNT(*) AS count FROM intros").get()).toEqual({ count: 0 });
  });
});
