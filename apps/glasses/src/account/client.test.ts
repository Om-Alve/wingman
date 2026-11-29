import type { Account } from "@wingman/shared";
import { describe, expect, test } from "vitest";
import type { FetchLike } from "../pairing/pairing";
import {
  disconnectNotion,
  disconnectTelegram,
  loadAccount,
  SIGNED_OUT_MESSAGE,
  saveProfile,
  signUp,
  startNotionConnect,
  startTelegramConnect,
} from "./client";

const RELAY = "https://relay.example.com";
const PAIRING = { relayUrl: RELAY, deviceToken: "tok_1" };
const ACCOUNT: Account = {
  name: "Om",
  profile: "I build glasses apps.",
  notion: { state: "disconnected" },
  telegram: { state: "disconnected" },
  usage: [{ kind: "briefs", used: 3, limit: 20 }],
  usageResetsAtIso: "2026-11-30T00:00:00.000Z",
};
const ACCOUNT_REPLY = JSON.stringify({ ok: true, account: ACCOUNT });

function relay(status: number, body: string) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

const unreachable: FetchLike = () => Promise.reject(new TypeError("Load failed"));

describe("signUp", () => {
  test("posts the trimmed name and returns the pairing with the normalized relay URL", async () => {
    const { calls, fetchImpl } = relay(200, '{"ok":true,"deviceToken":"tok_9"}');
    expect(await signUp(`${RELAY}/`, "  Om  ", fetchImpl)).toEqual({
      ok: true,
      relayUrl: RELAY,
      deviceToken: "tok_9",
    });
    expect(calls).toEqual([
      {
        url: `${RELAY}/signup`,
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"name":"Om"}',
        },
      },
    ]);
  });

  test.each(["", "   ", "x".repeat(61)])(
    "the name %j is refused without a request",
    async (name) => {
      const { calls, fetchImpl } = relay(200, "{}");
      expect(await signUp(RELAY, name, fetchImpl)).toEqual({
        ok: false,
        signedOut: false,
        message: "Enter your name, up to 60 characters.",
      });
      expect(calls).toEqual([]);
    },
  );

  test("a relay address that is not a URL is refused without a request", async () => {
    const { calls, fetchImpl } = relay(200, "{}");
    expect(await signUp("relay.example.com", "Om", fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "This build's Wingman address is not a URL: relay.example.com",
    });
    expect(calls).toEqual([]);
  });

  test("a refused sign-up reads as a sentence", async () => {
    const { fetchImpl } = relay(400, '{"ok":false,"error":"bad_request"}');
    expect(await signUp(RELAY, "Om", fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "Wingman did not accept that. Check what you typed and try again.",
    });
  });

  test("a network failure says Wingman cannot be reached", async () => {
    expect(await signUp(RELAY, "Om", unreachable)).toEqual({
      ok: false,
      signedOut: false,
      message: `Cannot reach Wingman at ${RELAY}.`,
    });
  });

  test("a reply that is not the sign-up shape says so", async () => {
    const { fetchImpl } = relay(502, "<html>Bad gateway</html>");
    expect(await signUp(RELAY, "Om", fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "Unexpected reply from Wingman (HTTP 502).",
    });
  });
});

describe("the account routes", () => {
  test("loadAccount gets /me as the wearer", async () => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    expect(await loadAccount(PAIRING, fetchImpl)).toEqual({ ok: true, account: ACCOUNT });
    expect(calls).toEqual([
      { url: `${RELAY}/me`, init: { method: "GET", headers: { authorization: "Bearer tok_1" } } },
    ]);
  });

  test("saveProfile puts the trimmed name and profile", async () => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    const update = { name: " Om ", profile: " I build glasses apps.\n" };
    expect(await saveProfile(PAIRING, update, fetchImpl)).toEqual({ ok: true, account: ACCOUNT });
    expect(calls).toEqual([
      {
        url: `${RELAY}/me/profile`,
        init: {
          method: "PUT",
          headers: { authorization: "Bearer tok_1", "content-type": "application/json" },
          body: '{"name":"Om","profile":"I build glasses apps."}',
        },
      },
    ]);
  });

  test("saveProfile accepts an empty profile", async () => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    await saveProfile(PAIRING, { name: "Om", profile: "" }, fetchImpl);
    expect(calls.map((call) => call.init.body)).toEqual(['{"name":"Om","profile":""}']);
  });

  test.each([
    [{ name: " ", profile: "" }, "Enter your name, up to 60 characters."],
    [{ name: "Om", profile: "x".repeat(6001) }, "Keep About you under 6000 characters."],
  ])("saveProfile refuses what the relay would, without a request", async (update, message) => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    expect(await saveProfile(PAIRING, update, fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message,
    });
    expect(calls).toEqual([]);
  });

  test("startNotionConnect posts and returns the page to open", async () => {
    const url = "https://api.notion.com/v1/oauth/authorize?client_id=abc&state=xyz";
    const { calls, fetchImpl } = relay(200, JSON.stringify({ ok: true, url }));
    expect(await startNotionConnect(PAIRING, fetchImpl)).toEqual({ ok: true, url });
    expect(calls).toEqual([
      {
        url: `${RELAY}/me/notion/connect`,
        init: { method: "POST", headers: { authorization: "Bearer tok_1" } },
      },
    ]);
  });

  test("startNotionConnect on a relay without Notion says so", async () => {
    const { fetchImpl } = relay(409, '{"ok":false,"error":"notion_unavailable"}');
    expect(await startNotionConnect(PAIRING, fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "Notion cannot be connected right now.",
    });
  });

  test("disconnectNotion deletes /me/notion and returns the account as it now is", async () => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    expect(await disconnectNotion(PAIRING, fetchImpl)).toEqual({ ok: true, account: ACCOUNT });
    expect(calls).toEqual([
      {
        url: `${RELAY}/me/notion`,
        init: { method: "DELETE", headers: { authorization: "Bearer tok_1" } },
      },
    ]);
  });

  test("startTelegramConnect posts and returns the bot link to open", async () => {
    const url = "https://t.me/wingman_bot?start=abc123";
    const { calls, fetchImpl } = relay(200, JSON.stringify({ ok: true, url }));
    expect(await startTelegramConnect(PAIRING, fetchImpl)).toEqual({ ok: true, url });
    expect(calls).toEqual([
      {
        url: `${RELAY}/me/telegram/connect`,
        init: { method: "POST", headers: { authorization: "Bearer tok_1" } },
      },
    ]);
  });

  test("startTelegramConnect on a relay without a Telegram bot says so", async () => {
    const { fetchImpl } = relay(409, '{"ok":false,"error":"telegram_unavailable"}');
    expect(await startTelegramConnect(PAIRING, fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "Telegram cannot be connected right now.",
    });
  });

  test("disconnectTelegram deletes /me/telegram and returns the account as it now is", async () => {
    const { calls, fetchImpl } = relay(200, ACCOUNT_REPLY);
    expect(await disconnectTelegram(PAIRING, fetchImpl)).toEqual({ ok: true, account: ACCOUNT });
    expect(calls).toEqual([
      {
        url: `${RELAY}/me/telegram`,
        init: { method: "DELETE", headers: { authorization: "Bearer tok_1" } },
      },
    ]);
  });

  test.each([
    ["loadAccount", () => loadAccount],
    ["startNotionConnect", () => startNotionConnect],
    ["disconnectNotion", () => disconnectNotion],
    ["startTelegramConnect", () => startTelegramConnect],
    ["disconnectTelegram", () => disconnectTelegram],
  ] as const)("%s on a relay that no longer knows this phone is signed out", async (_, call) => {
    const { fetchImpl } = relay(401, '{"ok":false,"error":"unauthorized"}');
    expect(await call()(PAIRING, fetchImpl)).toEqual({
      ok: false,
      signedOut: true,
      message: SIGNED_OUT_MESSAGE,
    });
  });

  test("saveProfile on a relay that no longer knows this phone is signed out", async () => {
    const { fetchImpl } = relay(401, '{"ok":false,"error":"unauthorized"}');
    expect(await saveProfile(PAIRING, { name: "Om", profile: "" }, fetchImpl)).toEqual({
      ok: false,
      signedOut: true,
      message: "This phone is no longer signed in. Tap Get started to start again.",
    });
  });

  test("a network failure is not a sign-out", async () => {
    expect(await loadAccount(PAIRING, unreachable)).toEqual({
      ok: false,
      signedOut: false,
      message: `Cannot reach Wingman at ${RELAY}.`,
    });
  });

  test("an account in the wrong shape is refused", async () => {
    const { fetchImpl } = relay(200, JSON.stringify({ ok: true, account: { name: "Om" } }));
    expect(await loadAccount(PAIRING, fetchImpl)).toEqual({
      ok: false,
      signedOut: false,
      message: "Unexpected reply from Wingman (HTTP 200).",
    });
  });
});
