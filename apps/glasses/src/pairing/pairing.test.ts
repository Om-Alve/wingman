import { fixtureRadar } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import {
  type FetchLike,
  forgetPairing,
  loadPairing,
  loadRadar,
  PAIRING_KEY,
  pairWithCode,
  RADAR_KEY,
  savePairing,
  saveRadar,
} from "./pairing";
import { createBridgeStore, createMemoryStore } from "./store";

const RADAR = fixtureRadar(new Date("2026-11-25T10:00:00.000Z"));
const PAIRING = { relayUrl: "http://127.0.0.1:8850", deviceToken: "tok_1" };

describe("stored pairing and radar", () => {
  test("round trip through the store", async () => {
    const store = createMemoryStore();
    await savePairing(store, PAIRING);
    await saveRadar(store, RADAR);
    expect(await loadPairing(store)).toEqual({
      relayUrl: "http://127.0.0.1:8850",
      deviceToken: "tok_1",
    });
    expect(await loadRadar(store)).toEqual(RADAR);
  });

  test("absent values load as null", async () => {
    const store = createMemoryStore();
    expect(await loadPairing(store)).toBeNull();
    expect(await loadRadar(store)).toBeNull();
  });

  test.each([
    ["corrupt JSON", "{relayUrl:"],
    ["the wrong shape", '{"relayUrl":"http://x"}'],
    ["an empty token", '{"relayUrl":"http://x","deviceToken":""}'],
  ])("a pairing stored as %s is treated as absent", async (_, raw) => {
    expect(await loadPairing(createMemoryStore({ [PAIRING_KEY]: raw }))).toBeNull();
  });

  test.each([
    ["corrupt JSON", "[[["],
    ["the wrong shape", '{"nextUp":null,"pendingIntros":[],"connectedToday":-1}'],
  ])("a radar stored as %s is treated as absent", async (_, raw) => {
    expect(await loadRadar(createMemoryStore({ [RADAR_KEY]: raw }))).toBeNull();
  });

  test("forgetPairing removes the pairing and the cached radar", async () => {
    const store = createMemoryStore();
    await savePairing(store, PAIRING);
    await saveRadar(store, RADAR);
    await forgetPairing(store);
    expect(await store.get(PAIRING_KEY)).toBeNull();
    expect(await store.get(RADAR_KEY)).toBeNull();
  });
});

describe("bridge store", () => {
  function fakeBridge(accept = true) {
    const values = new Map<string, string>();
    return {
      values,
      bridge: {
        getLocalStorage: async (key: string) => values.get(key) ?? "",
        setLocalStorage: async (key: string, value: string) => {
          if (accept) values.set(key, value);
          return accept;
        },
      },
    };
  }

  test("round trip, with the empty string meaning absent", async () => {
    const { bridge, values } = fakeBridge();
    const store = createBridgeStore(bridge);
    expect(await store.get("k")).toBeNull();
    await store.set("k", "v");
    expect(await store.get("k")).toBe("v");
    await store.remove("k");
    expect(values.get("k")).toBe("");
    expect(await store.get("k")).toBeNull();
  });

  test("a refused write rejects", async () => {
    const store = createBridgeStore(fakeBridge(false).bridge);
    await expect(store.set("k", "v")).rejects.toThrow("setLocalStorage refused k");
  });
});

describe("pairWithCode", () => {
  function relay(status: number, body: string) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    };
    return { calls, fetchImpl };
  }

  test("posts the code and returns the token with the normalized relay URL", async () => {
    const { calls, fetchImpl } = relay(200, '{"ok":true,"deviceToken":"tok_9"}');
    expect(await pairWithCode(" http://127.0.0.1:8850/ ", " 123456 ", fetchImpl)).toEqual({
      ok: true,
      relayUrl: "http://127.0.0.1:8850",
      deviceToken: "tok_9",
    });
    expect(calls).toEqual([
      {
        url: "http://127.0.0.1:8850/pair",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"code":"123456"}',
        },
      },
    ]);
  });

  test.each([
    ["unknown_code", "Unknown code. Check the 6 digits."],
    ["expired", "That code expired. Get a new one."],
    ["already_used", "That code was already used. Get a new one."],
    ["bad_request", "Pairing failed: bad_request."],
  ])("the relay error %s reads %s", async (error, message) => {
    const { fetchImpl } = relay(400, JSON.stringify({ ok: false, error }));
    expect(await pairWithCode("http://127.0.0.1:8850", "123456", fetchImpl)).toEqual({
      ok: false,
      message,
    });
  });

  test("a network failure says the relay cannot be reached", async () => {
    const fetchImpl: FetchLike = () => Promise.reject(new TypeError("Load failed"));
    expect(await pairWithCode("http://127.0.0.1:8850", "123456", fetchImpl)).toEqual({
      ok: false,
      message: "Cannot reach the relay at http://127.0.0.1:8850.",
    });
  });

  test("a reply that is not the pairing shape says so", async () => {
    const { fetchImpl } = relay(502, "<html>Bad gateway</html>");
    expect(await pairWithCode("http://127.0.0.1:8850", "123456", fetchImpl)).toEqual({
      ok: false,
      message: "Unexpected reply from the relay (HTTP 502).",
    });
  });

  test.each([
    ["12345", "Enter the 6-digit code."],
    ["12a456", "Enter the 6-digit code."],
  ])("the code %s is refused without a request", async (code, message) => {
    const { calls, fetchImpl } = relay(200, "{}");
    expect(await pairWithCode("http://127.0.0.1:8850", code, fetchImpl)).toEqual({
      ok: false,
      message,
    });
    expect(calls).toEqual([]);
  });

  test.each(["", "relay.example.com", "ftp://relay.example.com"])(
    "the relay URL %j is refused without a request",
    async (relayUrl) => {
      const { calls, fetchImpl } = relay(200, "{}");
      expect(await pairWithCode(relayUrl, "123456", fetchImpl)).toEqual({
        ok: false,
        message: "Enter a relay URL that starts with http:// or https://.",
      });
      expect(calls).toEqual([]);
    },
  );
});
