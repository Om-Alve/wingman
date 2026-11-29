import type { TelegramStatus } from "@wingman/shared";
import { z } from "zod";
import { OWNER_UID } from "../config";
import type { TelegramPort } from "../ports/telegram";
import type { TelegramBot } from "../ports/telegram-bot";
import type { ChatStore } from "./chats";

// Each wearer's own chat with the relay's bot: connecting it, sending to it, and forgetting it.
export type TelegramAccounts = {
  status(uid: string): Exclude<TelegramStatus, { state: "unavailable" }>;
  // The link that opens the bot in Telegram with a one-time code for its Start button.
  connectUrl(uid: string): Promise<string>;
  disconnect(uid: string): void;
  port(uid: string): TelegramPort | null;
  // An update Telegram sent to the webhook. Anything but a Start with a code is ignored.
  receive(update: unknown): Promise<void>;
  // The value Telegram sends in the X-Telegram-Bot-Api-Secret-Token header.
  webhookSecret: string;
};

type TelegramAccountsDeps = {
  bot: TelegramBot;
  store: ChatStore;
  // The chat .env names for the dev wearer, who never signs up.
  ownerChatId: string | null;
  webhookSecret: string;
};

const UpdateSchema = z.object({
  message: z.object({
    text: z.string(),
    chat: z.object({ id: z.union([z.number().int(), z.string()]), type: z.string() }),
  }),
});

const START = /^\/start ([A-Za-z0-9_-]{1,64})$/;

const CONNECTED = "Connected. Wingman will send your debriefs here.";
const STALE = "This link has expired. Open Wingman in the Even app and tap Connect Telegram again.";

export function createTelegramAccounts(deps: TelegramAccountsDeps): TelegramAccounts {
  const { bot, store, ownerChatId, webhookSecret } = deps;

  // A reply that fails to send changes nothing, so it is dropped.
  const reply = (chatId: string, text: string) =>
    bot
      .chat(chatId)
      .send(text)
      .catch(() => {});

  // A wearer's debrief only goes to the chat they connected, or for the dev wearer the one .env names.
  const chatOf = (uid: string): string | null =>
    uid === OWNER_UID && ownerChatId !== null ? ownerChatId : store.chatOf(uid);

  return {
    status(uid) {
      return { state: chatOf(uid) === null ? "disconnected" : "connected" };
    },

    async connectUrl(uid) {
      const username = await bot.username();
      return `https://t.me/${username}?start=${store.issueCode(uid)}`;
    },

    disconnect(uid) {
      store.forget(uid);
    },

    port(uid) {
      const chatId = chatOf(uid);
      return chatId === null ? null : bot.chat(chatId);
    },

    async receive(update) {
      const parsed = UpdateSchema.safeParse(update);
      if (!parsed.success) return;
      const { text, chat } = parsed.data.message;
      const code = START.exec(text.trim())?.[1];
      if (chat.type !== "private" || code === undefined) return;
      const chatId = String(chat.id);
      const uid = store.redeem(code);
      if (uid === null) {
        await reply(chatId, STALE);
        return;
      }
      store.connect(uid, chatId);
      await reply(chatId, CONNECTED);
    },

    webhookSecret,
  };
}
