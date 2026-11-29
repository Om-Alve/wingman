import { ACCOUNT_ROUTES } from "@wingman/shared";
import type { TelegramConfig } from "./config";
import { createTelegramBot, webhookSecret } from "./ports/telegram-bot";

// Points the bot's updates at this relay so wearers can connect their chats. Never throws: the
// line it returns says how it went, and the adapter's errors never carry the token.
export async function registerTelegramWebhook(
  telegram: TelegramConfig,
  publicUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = new URL(ACCOUNT_ROUTES.telegramWebhook, publicUrl).toString();
  try {
    await createTelegramBot(telegram.botToken, fetchImpl).setWebhook(
      url,
      webhookSecret(telegram.botToken),
    );
    return `[relay] telegram webhook: on, Telegram reaches ${url}`;
  } catch (error) {
    return `[relay] telegram webhook: failed, ${(error as Error).message}`;
  }
}
