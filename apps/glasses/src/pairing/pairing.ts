import { type RadarSnapshot, RadarSnapshotSchema } from "@backchannel/shared";
import { z } from "zod";
import type { KeyValueStore } from "./store";

export const PAIRING_KEY = "backchannel.pairing";
export const RADAR_KEY = "backchannel.radar";

const PairingSchema = z.object({ relayUrl: z.string().min(1), deviceToken: z.string().min(1) });
export type Pairing = z.infer<typeof PairingSchema>;

export type PairResult = ({ ok: true } & Pairing) | { ok: false; message: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const PairReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), deviceToken: z.string().min(1) }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

const PAIR_ERRORS: Record<string, string> = {
  unknown_code: "Unknown code. Check the 6 digits.",
  expired: "That code expired. Get a new one.",
  already_used: "That code was already used. Get a new one.",
};

const CODE = /^\d{6}$/;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

async function read<T>(store: KeyValueStore, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const raw = await store.get(key);
  if (raw === null) return null;
  const parsed = schema.safeParse(parseJson(raw));
  return parsed.success ? parsed.data : null;
}

export const loadPairing = (store: KeyValueStore) => read(store, PAIRING_KEY, PairingSchema);

// A radar cached under an earlier pairing may come from another relay, so it goes too.
export async function savePairing(store: KeyValueStore, pairing: Pairing): Promise<void> {
  await store.remove(RADAR_KEY);
  await store.set(PAIRING_KEY, JSON.stringify(pairing));
}

export const loadRadar = (store: KeyValueStore): Promise<RadarSnapshot | null> =>
  read(store, RADAR_KEY, RadarSnapshotSchema);

export const saveRadar = (store: KeyValueStore, radar: RadarSnapshot) =>
  store.set(RADAR_KEY, JSON.stringify(radar));

export async function forgetPairing(store: KeyValueStore): Promise<void> {
  await store.remove(PAIRING_KEY);
  await store.remove(RADAR_KEY);
}

export function normalizeRelayUrl(input: string): string | null {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (!URL.canParse(trimmed)) return null;
  const { protocol } = new URL(trimmed);
  return protocol === "http:" || protocol === "https:" ? trimmed : null;
}

export async function pairWithCode(
  relayUrl: string,
  code: string,
  fetchImpl: FetchLike,
): Promise<PairResult> {
  const base = normalizeRelayUrl(relayUrl);
  if (base === null) {
    return { ok: false, message: "Enter a relay URL that starts with http:// or https://." };
  }
  const digits = code.trim();
  if (!CODE.test(digits)) return { ok: false, message: "Enter the 6-digit code." };
  const response = await fetchImpl(`${base}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: digits }),
  }).catch(() => null);
  if (response === null) return { ok: false, message: `Cannot reach the relay at ${base}.` };
  const reply = PairReplySchema.safeParse(parseJson(await response.text()));
  if (!reply.success) {
    return { ok: false, message: `Unexpected reply from the relay (HTTP ${response.status}).` };
  }
  if (reply.data.ok) return { ok: true, relayUrl: base, deviceToken: reply.data.deviceToken };
  const { error } = reply.data;
  return { ok: false, message: PAIR_ERRORS[error] ?? `Pairing failed: ${error}.` };
}
