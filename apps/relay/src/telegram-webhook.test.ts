import { describe, expect, test } from "vitest";
import { webhookSecret } from "./ports/telegram-bot";
import { registerTelegramWebhook } from "./telegram-webhook";

const TELEGRAM = { botToken: "123456:SECRET-token", ownerChatId: null };

describe("registerTelegramWebhook", () => {
  test("points Telegram at the relay's webhook with the secret", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true, result: true }));
    }) as typeof fetch;
    const line = await registerTelegramWebhook(TELEGRAM, "https://relay.example", fetchImpl);
    expect(bodies).toEqual([
      {
        url: "https://relay.example/telegram/webhook",
        secret_token: webhookSecret(TELEGRAM.botToken),
        allowed_updates: ["message"],
      },
    ]);
    expect(line).toBe(
      "[relay] telegram webhook: on, Telegram reaches https://relay.example/telegram/webhook",
    );
  });

  test("a failure becomes a line without the token", async () => {
    const fetchImpl = (async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    }) as typeof fetch;
    const line = await registerTelegramWebhook(TELEGRAM, "https://relay.example", fetchImpl);
    expect(line).toBe("[relay] telegram webhook: failed, Telegram request failed");
    expect(line).not.toContain(TELEGRAM.botToken);
  });
});
