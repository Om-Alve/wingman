import { describe, expect, test } from "vitest";
import type { Fetch } from "../ports/fetch";
import { bearerMatches, type OwnerCode, ownerCodeReport, requestOwnerCode } from "./owner-code";

const SECRET = "pairing-secret-0123456789";
const RELAY = "https://relay.example";
const NOW = new Date("2026-11-25T10:01:30.900Z");
const ISSUED: OwnerCode = {
  ok: true,
  code: "482913",
  expiresAtIso: "2026-11-25T10:11:30.900Z",
  pairedDevices: 1,
};

function answering(status: number, body: unknown) {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: Fetch = async (url, init) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
  return { sent, fetchImpl };
}

describe("bearerMatches", () => {
  test.each([
    [`Bearer ${SECRET}`, true],
    [`Bearer ${SECRET}x`, false],
    [SECRET, false],
    ["", false],
    [undefined, false],
  ])("%j is %s", (header, matches) => {
    expect(bearerMatches(header, SECRET)).toBe(matches);
  });
});

describe("requestOwnerCode", () => {
  test("posts the secret as a bearer token to /pairing-code and returns the code", async () => {
    const { sent, fetchImpl } = answering(200, ISSUED);
    expect(await requestOwnerCode({ relayUrl: `${RELAY}/`, secret: SECRET, fetchImpl })).toEqual({
      kind: "issued",
      code: ISSUED,
    });
    expect(sent).toEqual([
      {
        url: "https://relay.example/pairing-code",
        init: { method: "POST", headers: { Authorization: `Bearer ${SECRET}` } },
      },
    ]);
  });

  test.each([
    ["a 401 is refused", 401, { ok: false, error: "unauthorized" }, { kind: "refused" }],
    ["a 404 is unavailable", 404, { ok: false, error: "not_found" }, { kind: "unavailable" }],
    [
      "a 500 failed",
      500,
      { ok: false },
      { kind: "failed", detail: "https://relay.example/pairing-code answered 500" },
    ],
    [
      "a 200 without a code failed",
      200,
      { ok: true },
      { kind: "failed", detail: "https://relay.example/pairing-code answered 200" },
    ],
  ])("%s", async (_label, status, body, result) => {
    const { fetchImpl } = answering(status, body);
    expect(await requestOwnerCode({ relayUrl: RELAY, secret: SECRET, fetchImpl })).toEqual(result);
  });

  test("an unreachable relay failed", async () => {
    const fetchImpl: Fetch = () => Promise.reject(new Error("ECONNREFUSED"));
    expect(await requestOwnerCode({ relayUrl: RELAY, secret: SECRET, fetchImpl })).toEqual({
      kind: "failed",
      detail: "could not reach https://relay.example/pairing-code",
    });
  });
});

describe("ownerCodeReport", () => {
  test("an issued code names the code, its expiry, and the URL for the pairing form", () => {
    expect(ownerCodeReport({ kind: "issued", code: ISSUED }, RELAY, NOW)).toEqual([
      "Pairing code: 482913",
      "Expires: 2026-11-25T10:11:30.900Z, in 10 minutes",
      "Relay URL: https://relay.example",
      "On the plugin's phone page, enter the relay URL and the code, then tap Pair.",
      "Glasses paired so far: 1",
    ]);
  });

  test.each([
    [
      { kind: "refused" } as const,
      "The relay at https://relay.example refused PAIRING_SECRET. Use the value the relay runs with.",
    ],
    [
      { kind: "unavailable" } as const,
      "The relay at https://relay.example has no PAIRING_SECRET set, so it issues no codes.",
    ],
    [{ kind: "failed", detail: "boom" } as const, "No code: boom."],
  ])("%j says why there is no code", (result, line) => {
    expect(ownerCodeReport(result, RELAY, NOW)).toEqual([line]);
  });
});
