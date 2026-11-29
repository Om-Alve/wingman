import { describe, expect, test } from "vitest";
import { createTelegramBot, TELEGRAM_MAX_CHARS, webhookSecret } from "./telegram-bot";

const TOKEN = "123456:SECRET-token";

type Call = { url: string; body: unknown };

function fakeFetch(...replies: [status: number, reply: unknown][]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const [status, reply] = replies[Math.min(calls.length, replies.length) - 1] ?? [200, {}];
    return new Response(JSON.stringify(reply), { status });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("createTelegramBot", () => {
  test("posts plain text to the chat it was given", async () => {
    const { calls, fetchImpl } = fakeFetch([200, { ok: true, result: {} }]);
    await createTelegramBot(TOKEN, fetchImpl).chat("-1001234").send("Hello");
    expect(calls).toEqual([
      {
        url: "https://api.telegram.org/bot123456:SECRET-token/sendMessage",
        body: { chat_id: "-1001234", text: "Hello", disable_web_page_preview: true },
      },
    ]);
  });

  test("clips a message longer than Telegram allows", async () => {
    const { calls, fetchImpl } = fakeFetch([200, { ok: true }]);
    await createTelegramBot(TOKEN, fetchImpl).chat("42").send("a".repeat(5000));
    expect(calls[0]?.body).toMatchObject({ text: `${"a".repeat(TELEGRAM_MAX_CHARS - 1)}…` });
  });

  test.each([
    [
      400,
      { ok: false, description: "Bad Request: chat not found" },
      "Telegram: 400 Bad Request: chat not found",
    ],
    [
      200,
      { ok: false, description: "Forbidden: bot was blocked" },
      "Telegram: 200 Forbidden: bot was blocked",
    ],
    [502, "not json", "Telegram: 502"],
  ])("a %i reply throws its status and description", async (status, reply, message) => {
    const { fetchImpl } = fakeFetch([status, reply]);
    await expect(createTelegramBot(TOKEN, fetchImpl).chat("42").send("Hi")).rejects.toThrow(
      new Error(message),
    );
  });

  test("a failed request never shows the bot token", async () => {
    const fetchImpl = (async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    }) as typeof fetch;
    const error = await createTelegramBot(TOKEN, fetchImpl)
      .setWebhook("https://relay.example/telegram/webhook", "s")
      .catch((caught: unknown) => caught);
    expect(error).toEqual(new Error("Telegram request failed"));
    expect(String((error as Error).message)).not.toContain(TOKEN);
    expect((error as Error).cause).toBe(undefined);
  });

  test("reads the username once and remembers it", async () => {
    const { calls, fetchImpl } = fakeFetch([
      200,
      { ok: true, result: { username: "wingman_bot" } },
    ]);
    const bot = createTelegramBot(TOKEN, fetchImpl);
    expect(await bot.username()).toBe("wingman_bot");
    expect(await bot.username()).toBe("wingman_bot");
    expect(calls).toEqual([
      { url: "https://api.telegram.org/bot123456:SECRET-token/getMe", body: {} },
    ]);
  });

  test("asks for the username again after a failure", async () => {
    const { calls, fetchImpl } = fakeFetch(
      [502, "not json"],
      [200, { ok: true, result: { username: "wingman_bot" } }],
    );
    const bot = createTelegramBot(TOKEN, fetchImpl);
    await expect(bot.username()).rejects.toThrow(new Error("Telegram: 502"));
    expect(await bot.username()).toBe("wingman_bot");
    expect(calls).toHaveLength(2);
  });

  test("registers the webhook for messages with its secret", async () => {
    const { calls, fetchImpl } = fakeFetch([200, { ok: true, result: true }]);
    await createTelegramBot(TOKEN, fetchImpl).setWebhook(
      "https://relay.example/telegram/webhook",
      "abc",
    );
    expect(calls).toEqual([
      {
        url: "https://api.telegram.org/bot123456:SECRET-token/setWebhook",
        body: {
          url: "https://relay.example/telegram/webhook",
          secret_token: "abc",
          allowed_updates: ["message"],
        },
      },
    ]);
  });
});

describe("webhookSecret", () => {
  test("is stable per token, fits Telegram's alphabet, and hides the token", () => {
    const secret = webhookSecret(TOKEN);
    expect(webhookSecret(TOKEN)).toBe(secret);
    expect(webhookSecret("654321:other")).not.toBe(secret);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
    expect(secret).not.toContain("SECRET");
  });
});
