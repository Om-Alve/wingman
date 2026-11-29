import type { Database } from "../db/database";
import { transaction } from "../db/database";

// What a hosted relay pays for per wearer: a brief's research and writing, the speech recognition
// and cues of a live conversation, and the model call that routes each thing said or typed.
export const METER_KINDS = ["briefs", "live_seconds", "utterances"] as const;
export type MeterKind = (typeof METER_KINDS)[number];

// wearer is each wearer's allowance for a day. total, where set, is a ceiling on all wearers
// together, so open sign-up cannot run the bill past it.
export type UsageLimits = {
  wearer: Record<MeterKind, number>;
  total: Partial<Record<MeterKind, number>>;
};

export const DEFAULT_USAGE_LIMITS: UsageLimits = {
  wearer: { briefs: 20, live_seconds: 120 * 60, utterances: 300 },
  total: {},
};

export type Meter = {
  limits: UsageLimits;
  used(uid: string, kind: MeterKind): number;
  // What the wearer may still use today: the rest of their allowance, or of everyone's when
  // that is less. Never below zero.
  remaining(uid: string, kind: MeterKind): number;
  // Takes the amount if that much remains. False takes nothing.
  take(uid: string, kind: MeterKind, amount: number): boolean;
  // Counts what was used whatever remains, for use whose size is known only afterwards.
  add(uid: string, kind: MeterKind, amount: number): void;
  // When today's usage stops counting.
  resetsAt(): Date;
};

const DAY_MS = 24 * 60 * 60_000;

// A day of usage runs from midnight UTC.
const dayOf = (now: Date) => now.toISOString().slice(0, 10);

export function createMeter(db: Database, limits: UsageLimits, now: () => Date): Meter {
  const selectUsed = db.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS used FROM usage WHERE uid = ? AND day = ? AND kind = ?",
  );
  const selectTotal = db.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS used FROM usage WHERE day = ? AND kind = ?",
  );
  const addUsed = db.prepare(`
    INSERT INTO usage (uid, day, kind, amount) VALUES (?, ?, ?, ?)
    ON CONFLICT (uid, day, kind) DO UPDATE SET amount = amount + excluded.amount
  `);

  const used = (uid: string, kind: MeterKind) =>
    Number(selectUsed.get(uid, dayOf(now()), kind)?.used);

  function remaining(uid: string, kind: MeterKind): number {
    const own = limits.wearer[kind] - used(uid, kind);
    const ceiling = limits.total[kind];
    if (ceiling === undefined) return Math.max(0, own);
    const all = Number(selectTotal.get(dayOf(now()), kind)?.used);
    return Math.max(0, Math.min(own, ceiling - all));
  }

  const add = (uid: string, kind: MeterKind, amount: number) => {
    if (amount > 0) addUsed.run(uid, dayOf(now()), kind, amount);
  };

  return {
    limits,
    used,
    remaining,
    add,
    take: (uid, kind, amount) =>
      transaction(db, () => {
        if (remaining(uid, kind) < amount) return false;
        add(uid, kind, amount);
        return true;
      }),
    resetsAt: () => new Date((Math.floor(now().getTime() / DAY_MS) + 1) * DAY_MS),
  };
}
