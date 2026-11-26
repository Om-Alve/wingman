import { createHash, randomBytes, randomInt } from "node:crypto";
import { normalizeHandle } from "@backchannel/shared";
import { z } from "zod";
import { type Database, transaction } from "../db/database";

export type PairingDeps = {
  now: () => Date;
  randomCode: () => string;
  randomToken: () => string;
};

export type IssuedCode = { code: string; expiresAtIso: string };

export type RedeemFailure = "unknown_code" | "expired" | "already_used";

export type RedeemResult = { ok: true; deviceToken: string } | { ok: false; reason: RedeemFailure };

export type UserRecord = {
  uid: string;
  name: string;
  telegram: { userId: number; handle: string | undefined } | null;
};

export type DeviceSummary = { count: number; lastSeenAtIso: string | null };

export type Pairing = {
  ensureUser(uid: string, name: string): void;
  upsertUser(user: UserRecord): void;
  userName(uid: string): string | null;
  deviceSummary(uid: string): DeviceSummary;
  issueCode(uid: string): IssuedCode;
  redeem(code: string): RedeemResult;
  authenticate(deviceToken: string): { uid: string } | null;
};

const CODE_TTL_MS = 10 * 60_000;
const MAX_CODE_DRAWS = 20;

export const cryptoRandom: Pick<PairingDeps, "randomCode" | "randomToken"> = {
  randomCode: () => String(randomInt(0, 1_000_000)).padStart(6, "0"),
  randomToken: () => randomBytes(32).toString("base64url"),
};

export function hashToken(deviceToken: string): string {
  return createHash("sha256").update(deviceToken).digest("hex");
}

const CodeRowSchema = z.object({
  uid: z.string(),
  expires_at: z.string(),
  redeemed_at: z.string().nullable(),
});
type CodeRow = z.infer<typeof CodeRowSchema>;

const UserNameRowSchema = z.object({ name: z.string() });

const DeviceSummaryRowSchema = z.object({
  count: z.number().int(),
  last_seen_at: z.string().nullable(),
});

type CodeState = { kind: "redeemable"; uid: string } | { kind: "rejected"; reason: RedeemFailure };

function classifyCode(row: CodeRow | null, now: Date): CodeState {
  if (row === null) return { kind: "rejected", reason: "unknown_code" };
  if (row.redeemed_at !== null) return { kind: "rejected", reason: "already_used" };
  if (now.getTime() > Date.parse(row.expires_at)) return { kind: "rejected", reason: "expired" };
  return { kind: "redeemable", uid: row.uid };
}

export function createPairing(db: Database, deps: PairingDeps): Pairing {
  const insertUser = db.prepare(
    "INSERT INTO users (uid, name, created_at) VALUES (?, ?, ?) ON CONFLICT (uid) DO NOTHING",
  );
  const upsertUserRow = db.prepare(`
    INSERT INTO users (uid, name, telegram_user_id, telegram_handle, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET
      name = excluded.name,
      telegram_user_id = excluded.telegram_user_id,
      telegram_handle = excluded.telegram_handle
  `);
  const selectUserName = db.prepare("SELECT name FROM users WHERE uid = ?");
  const selectDeviceSummary = db.prepare(
    "SELECT COUNT(*) AS count, MAX(last_seen_at) AS last_seen_at FROM devices WHERE uid = ?",
  );
  const selectCode = db.prepare(
    "SELECT uid, expires_at, redeemed_at FROM pairing_codes WHERE code = ?",
  );
  const deleteUnredeemed = db.prepare(
    "DELETE FROM pairing_codes WHERE uid = ? AND redeemed_at IS NULL",
  );
  const upsertCode = db.prepare(`
    INSERT INTO pairing_codes (code, uid, expires_at, redeemed_at) VALUES (?, ?, ?, NULL)
    ON CONFLICT (code) DO UPDATE SET
      uid = excluded.uid, expires_at = excluded.expires_at, redeemed_at = NULL
  `);
  const markRedeemed = db.prepare("UPDATE pairing_codes SET redeemed_at = ? WHERE code = ?");
  const insertDevice = db.prepare(
    "INSERT INTO devices (token_hash, uid, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
  );
  const selectDevice = db.prepare("SELECT uid FROM devices WHERE token_hash = ?");
  const touchDevice = db.prepare("UPDATE devices SET last_seen_at = ? WHERE token_hash = ?");

  const readCode = (code: string): CodeRow | null => {
    const row = selectCode.get(code);
    return row === undefined ? null : CodeRowSchema.parse(row);
  };

  const drawFreeCode = (now: Date): string => {
    for (let draw = 0; draw < MAX_CODE_DRAWS; draw++) {
      const code = deps.randomCode();
      if (classifyCode(readCode(code), now).kind !== "redeemable") return code;
    }
    throw new Error(`No free pairing code after ${MAX_CODE_DRAWS} draws`);
  };

  return {
    ensureUser(uid, name) {
      insertUser.run(uid, name, deps.now().toISOString());
    },

    upsertUser({ uid, name, telegram }) {
      const handle = telegram?.handle;
      upsertUserRow.run(
        uid,
        name,
        telegram?.userId ?? null,
        handle === undefined ? null : normalizeHandle(handle),
        deps.now().toISOString(),
      );
    },

    userName(uid) {
      const row = selectUserName.get(uid);
      return row === undefined ? null : UserNameRowSchema.parse(row).name;
    },

    deviceSummary(uid) {
      const row = DeviceSummaryRowSchema.parse(selectDeviceSummary.get(uid));
      return { count: row.count, lastSeenAtIso: row.last_seen_at };
    },

    issueCode(uid) {
      return transaction(db, () => {
        const now = deps.now();
        deleteUnredeemed.run(uid);
        const code = drawFreeCode(now);
        const expiresAtIso = new Date(now.getTime() + CODE_TTL_MS).toISOString();
        upsertCode.run(code, uid, expiresAtIso);
        return { code, expiresAtIso };
      });
    },

    redeem(code) {
      return transaction(db, (): RedeemResult => {
        const now = deps.now();
        const state = classifyCode(readCode(code), now);
        if (state.kind === "rejected") return { ok: false, reason: state.reason };
        const nowIso = now.toISOString();
        const deviceToken = deps.randomToken();
        markRedeemed.run(nowIso, code);
        insertDevice.run(hashToken(deviceToken), state.uid, nowIso, nowIso);
        return { ok: true, deviceToken };
      });
    },

    authenticate(deviceToken) {
      const tokenHash = hashToken(deviceToken);
      const row = selectDevice.get(tokenHash);
      if (row === undefined) return null;
      touchDevice.run(deps.now().toISOString(), tokenHash);
      return { uid: z.object({ uid: z.string() }).parse(row).uid };
    },
  };
}
