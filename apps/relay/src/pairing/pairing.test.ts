import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { type FakeDeps, fakeDeps } from "../testing";
import { createPairing, cryptoRandom, hashToken, type Pairing } from "./pairing";

const TOKEN_A = "dG9rZW4tYS0zMi1ieXRlcy1vZi1yYW5kb20tZGF0YSE";
const TOKEN_B = "dG9rZW4tYi0zMi1ieXRlcy1vZi1yYW5kb20tZGF0YSE";

let db: Database;
let deps: FakeDeps;
let pairing: Pairing;

function setup(codes: readonly string[]): void {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-25T10:00:00.000Z", { codes, tokens: [TOKEN_A, TOKEN_B] });
  pairing = createPairing(db, deps);
  pairing.ensureUser("u_wearer", "Wearer");
  pairing.ensureUser("u_other", "Other");
}

beforeEach(() => setup(["111111", "222222", "333333"]));

describe("pairing", () => {
  test("issue then redeem returns a token that authenticates to the uid", () => {
    expect(pairing.issueCode("u_wearer")).toEqual({
      code: "111111",
      expiresAtIso: "2026-11-25T10:10:00.000Z",
    });
    expect(pairing.redeem("111111")).toEqual({ ok: true, deviceToken: TOKEN_A });
    expect(pairing.authenticate(TOKEN_A)).toEqual({ uid: "u_wearer" });
  });

  test("a redeemed code returns already_used and mints no second device", () => {
    pairing.issueCode("u_wearer");
    pairing.redeem("111111");
    expect(pairing.redeem("111111")).toEqual({ ok: false, reason: "already_used" });
    expect(pairing.authenticate(TOKEN_B)).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS count FROM devices").get()).toEqual({ count: 1 });
  });

  test("a code is redeemable at exactly 10 minutes", () => {
    pairing.issueCode("u_wearer");
    deps.setNow("2026-11-25T10:10:00.000Z");
    expect(pairing.redeem("111111")).toEqual({ ok: true, deviceToken: TOKEN_A });
  });

  test("a code at 10 minutes plus 1 ms returns expired", () => {
    pairing.issueCode("u_wearer");
    deps.setNow("2026-11-25T10:10:00.001Z");
    expect(pairing.redeem("111111")).toEqual({ ok: false, reason: "expired" });
  });

  test("an unknown code returns unknown_code", () => {
    expect(pairing.redeem("999999")).toEqual({ ok: false, reason: "unknown_code" });
  });

  test("issuing twice for one uid makes the first code fail", () => {
    pairing.issueCode("u_wearer");
    expect(pairing.issueCode("u_wearer").code).toBe("222222");
    expect(pairing.redeem("111111")).toEqual({ ok: false, reason: "unknown_code" });
    expect(pairing.redeem("222222")).toEqual({ ok: true, deviceToken: TOKEN_A });
  });

  test("issuing for one uid leaves another uid's code live", () => {
    pairing.issueCode("u_other");
    pairing.issueCode("u_wearer");
    expect(pairing.redeem("111111")).toEqual({ ok: true, deviceToken: TOKEN_A });
    expect(pairing.authenticate(TOKEN_A)).toEqual({ uid: "u_other" });
  });

  test("a collision with another uid's live code is redrawn", () => {
    setup(["111111", "111111", "111111", "444444"]);
    pairing.issueCode("u_other");
    expect(pairing.issueCode("u_wearer").code).toBe("444444");
    expect(pairing.redeem("111111")).toEqual({ ok: true, deviceToken: TOKEN_A });
    expect(pairing.authenticate(TOKEN_A)).toEqual({ uid: "u_other" });
  });

  test("a dead code number can be issued again", () => {
    setup(["111111", "111111"]);
    pairing.issueCode("u_other");
    pairing.redeem("111111");
    expect(pairing.issueCode("u_wearer").code).toBe("111111");
    expect(pairing.redeem("111111")).toEqual({ ok: true, deviceToken: TOKEN_B });
    expect(pairing.authenticate(TOKEN_B)).toEqual({ uid: "u_wearer" });
  });

  test("the database holds only the token hash, never the token", () => {
    pairing.issueCode("u_wearer");
    pairing.redeem("111111");
    const rows = db.prepare("SELECT token_hash, uid FROM devices").all();
    expect(rows).toEqual([
      {
        token_hash: "26b048ba666c802693b7a346254730bdd0362ed1935951b28ca78a147d017030",
        uid: "u_wearer",
      },
    ]);
    expect(rows[0]?.token_hash).toBe(hashToken(TOKEN_A));
    expect(JSON.stringify(rows)).not.toContain(TOKEN_A);
  });

  test("authenticate rejects an unknown token and updates last_seen_at for a known one", () => {
    pairing.issueCode("u_wearer");
    pairing.redeem("111111");
    expect(pairing.authenticate("not-a-token")).toBeNull();

    deps.setNow("2026-11-25T12:00:00.000Z");
    pairing.authenticate(TOKEN_A);
    expect(db.prepare("SELECT created_at, last_seen_at FROM devices").get()).toEqual({
      created_at: "2026-11-25T10:00:00.000Z",
      last_seen_at: "2026-11-25T12:00:00.000Z",
    });
  });

  test("ensureUser is idempotent and keeps the first name", () => {
    pairing.ensureUser("u_wearer", "Renamed");
    expect(db.prepare("SELECT uid, name FROM users ORDER BY uid").all()).toEqual([
      { uid: "u_other", name: "Other" },
      { uid: "u_wearer", name: "Wearer" },
    ]);
  });

  test("userName returns the stored name, or null for an unknown uid", () => {
    expect([pairing.userName("u_wearer"), pairing.userName("u_nobody")]).toEqual(["Wearer", null]);
  });

  test("upsertUser inserts once, then updates a changed name or handle", () => {
    const users = () =>
      db
        .prepare(
          "SELECT uid, name, telegram_user_id, telegram_handle, created_at FROM users WHERE uid = 'tg:42'",
        )
        .all();
    const ada = { uid: "tg:42", name: "Ada", telegram: { userId: 42, handle: "Ada_W" } };
    pairing.upsertUser(ada);
    deps.setNow("2026-11-25T11:00:00.000Z");
    pairing.upsertUser(ada);
    expect(users()).toEqual([
      {
        uid: "tg:42",
        name: "Ada",
        telegram_user_id: 42,
        telegram_handle: "ada_w",
        created_at: "2026-11-25T10:00:00.000Z",
      },
    ]);

    const renamed = {
      uid: "tg:42",
      name: "Ada Lovelace",
      telegram: { userId: 42, handle: "countess" },
    };
    pairing.upsertUser(renamed);
    pairing.upsertUser(renamed);
    expect(users()).toEqual([
      {
        uid: "tg:42",
        name: "Ada Lovelace",
        telegram_user_id: 42,
        telegram_handle: "countess",
        created_at: "2026-11-25T10:00:00.000Z",
      },
    ]);

    pairing.upsertUser({ uid: "tg:42", name: "Ada", telegram: { userId: 42, handle: undefined } });
    expect(users()).toEqual([
      {
        uid: "tg:42",
        name: "Ada",
        telegram_user_id: 42,
        telegram_handle: null,
        created_at: "2026-11-25T10:00:00.000Z",
      },
    ]);

    pairing.upsertUser({ uid: "dev:ada", name: "Ada Dev", telegram: null });
    pairing.upsertUser({ uid: "dev:ada", name: "Ada Renamed", telegram: null });
    expect(
      db
        .prepare(
          "SELECT uid, name, telegram_user_id, telegram_handle FROM users WHERE uid = 'dev:ada'",
        )
        .all(),
    ).toEqual([
      { uid: "dev:ada", name: "Ada Renamed", telegram_user_id: null, telegram_handle: null },
    ]);
  });

  test("deviceSummary counts a user's devices and reports the latest last-seen time", () => {
    expect(pairing.deviceSummary("u_wearer")).toEqual({ count: 0, lastSeenAtIso: null });
    pairing.issueCode("u_wearer");
    pairing.redeem("111111");
    deps.setNow("2026-11-25T10:05:00.000Z");
    pairing.issueCode("u_wearer");
    pairing.redeem("222222");
    deps.setNow("2026-11-25T10:07:00.000Z");
    pairing.authenticate(TOKEN_A);
    expect(pairing.deviceSummary("u_wearer")).toEqual({
      count: 2,
      lastSeenAtIso: "2026-11-25T10:07:00.000Z",
    });
    expect(pairing.deviceSummary("u_other")).toEqual({ count: 0, lastSeenAtIso: null });
  });
});

describe("cryptoRandom", () => {
  test("draws 6-digit codes and 32-byte base64url tokens", () => {
    expect(cryptoRandom.randomCode()).toMatch(/^\d{6}$/);
    const token = cryptoRandom.randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });
});
