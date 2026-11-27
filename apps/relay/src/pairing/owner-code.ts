import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Fetch } from "../ports/fetch";

export const OWNER_CODE_PATH = "/pairing-code";

export const OwnerCodeSchema = z.object({
  ok: z.literal(true),
  code: z.string().regex(/^\d{6}$/),
  expiresAtIso: z.iso.datetime({ offset: true }),
  pairedDevices: z.number().int().nonnegative(),
});
export type OwnerCode = z.infer<typeof OwnerCodeSchema>;

export type OwnerCodeResult =
  | { kind: "issued"; code: OwnerCode }
  | { kind: "refused" }
  | { kind: "unavailable" }
  | { kind: "failed"; detail: string };

const digest = (text: string) => createHash("sha256").update(text).digest();

// Equal-length digests let timingSafeEqual compare a header of any length.
export function bearerMatches(header: string | undefined, secret: string): boolean {
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`));
}

export async function requestOwnerCode({
  relayUrl,
  secret,
  fetchImpl,
}: {
  relayUrl: string;
  secret: string;
  fetchImpl: Fetch;
}): Promise<OwnerCodeResult> {
  const url = `${relayUrl.replace(/\/+$/, "")}${OWNER_CODE_PATH}`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
  }).catch((cause: unknown) => cause);
  if (!(response instanceof Response)) {
    return { kind: "failed", detail: `could not reach ${url}` };
  }
  if (response.status === 401) return { kind: "refused" };
  if (response.status === 404) return { kind: "unavailable" };
  const body = OwnerCodeSchema.safeParse(await response.json().catch(() => null));
  if (!response.ok || !body.success) {
    return { kind: "failed", detail: `${url} answered ${response.status}` };
  }
  return { kind: "issued", code: body.data };
}

export function ownerCodeReport(result: OwnerCodeResult, relayUrl: string, now: Date): string[] {
  switch (result.kind) {
    case "issued": {
      const { code, expiresAtIso, pairedDevices } = result.code;
      const minutes = Math.round((Date.parse(expiresAtIso) - now.getTime()) / 60_000);
      return [
        `Pairing code: ${code}`,
        `Expires: ${expiresAtIso}, in ${minutes} minutes`,
        `Relay URL: ${relayUrl}`,
        "On the plugin's phone page, enter the relay URL and the code, then tap Pair.",
        `Glasses paired so far: ${pairedDevices}`,
      ];
    }
    case "refused":
      return [
        `The relay at ${relayUrl} refused PAIRING_SECRET. Use the value the relay runs with.`,
      ];
    case "unavailable":
      return [`The relay at ${relayUrl} has no PAIRING_SECRET set, so it issues no codes.`];
    case "failed":
      return [`No code: ${result.detail}.`];
  }
}
