import { createHash } from "node:crypto";
import { z } from "zod";
import type { TelegramPort } from "./telegram";

export const TELEGRAM_MAX_CHARS = 4096;

const TIMEOUT_MS = 10_000;

const ReplySchema = z.object({
  ok: z.boolean(),
  description: z.string().optional(),
  result: z.unknown().optional(),
});

const MeSchema = z.object({ username: z.string().min(1) });

export type TelegramBot = {
  // The port that sends to one chat.
  chat(chatId: string): TelegramPort;
  // The bot's @username without the @, read once with getMe and then remembered.
  username(): Promise<string>;
  setWebhook(url: string, secret: string): Promise<void>;
};

// The value Telegram sends back in the X-Telegram-Bot-Api-Secret-Token header of every webhook
// call. Hex fits Telegram's alphabet for it and does not reveal the token.
export function webhookSecret(botToken: string): string {
  return createHash("sha256").update(`wingman telegram webhook:${botToken}`).digest("hex");
}

// Clips by code point so a cut never splits an emoji.
function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length <= TELEGRAM_MAX_CHARS
    ? text
    : `${chars.slice(0, TELEGRAM_MAX_CHARS - 1).join("")}…`;
}

// The url carries the bot token, so no error from fetch is passed on.
export function createTelegramBot(botToken: string, fetchImpl: typeof fetch = fetch): TelegramBot {
  async function call(method: string, body: object): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error("Telegram request failed");
    }
    const reply = ReplySchema.safeParse(await response.json().catch(() => null));
    if (response.ok && reply.success && reply.data.ok) return reply.data.result;
    const description = reply.success ? reply.data.description : undefined;
    throw new Error(
      `Telegram: ${response.status}${description === undefined ? "" : ` ${description}`}`,
    );
  }

  let username: Promise<string> | null = null;

  return {
    chat(chatId) {
      return {
        async send(text) {
          await call("sendMessage", {
            chat_id: chatId,
            text: clip(text),
            disable_web_page_preview: true,
          });
        },
      };
    },
    username() {
      if (username !== null) return username;
      const asked = call("getMe", {}).then((result) => {
        const me = MeSchema.safeParse(result);
        if (!me.success) throw new Error("Telegram: getMe gave no username");
        return me.data.username;
      });
      // A failure is forgotten so the next call asks again.
      asked.catch(() => {
        if (username === asked) username = null;
      });
      username = asked;
      return asked;
    },
    async setWebhook(url, secret) {
      await call("setWebhook", { url, secret_token: secret, allowed_updates: ["message"] });
    },
  };
}
