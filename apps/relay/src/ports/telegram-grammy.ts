import { normalizeHandle } from "@backchannel/shared";
import type { Bot } from "grammy";
import type { TelegramChatStore } from "../stores/telegram-chats";
import type { TelegramPort } from "./telegram";

export type TelegramBotControl = {
  readonly botUsername: string;
  // Settles only when polling ends: resolves after stop(), rejects when Telegram refuses the bot.
  start(): Promise<void>;
  stop(): Promise<void>;
};

export type GrammyTelegram = TelegramPort & TelegramBotControl;

export type GrammyTelegramDeps = {
  bot: Bot;
  botUsername: string;
  chats: TelegramChatStore;
  miniAppUrl: string | null;
};

export const WELCOME_TEXT =
  "Backchannel coaches you through the conversations you have on your glasses. " +
  "Your briefs and recaps arrive here.";
export const NO_MINIAPP_TEXT =
  "The Backchannel Mini App opens from here once the relay has a public HTTPS URL.";
export const OPEN_MINIAPP_TEXT = "Open Backchannel";
export const POINT_TO_START_TEXT = "Send /start to see what this bot does.";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrammyTelegram({
  bot,
  botUsername,
  chats,
  miniAppUrl,
}: GrammyTelegramDeps): GrammyTelegram {
  function chatIdFor(handle: string): number {
    const chat = chats.findByHandle(handle);
    if (chat === null) throw new Error(`@${normalizeHandle(handle)} has not started the bot`);
    return chat.chatId;
  }

  bot.use(async (ctx, next) => {
    const { from, chat } = ctx;
    if (from !== undefined && chat?.type === "private") {
      chats.upsert({
        telegramUserId: from.id,
        chatId: chat.id,
        handle: from.username,
        firstName: from.first_name,
      });
    }
    await next();
  });

  bot.command("start", async (ctx) => {
    if (miniAppUrl === null) {
      await ctx.reply(`${WELCOME_TEXT} ${NO_MINIAPP_TEXT}`);
      return;
    }
    await ctx.reply(WELCOME_TEXT, {
      reply_markup: {
        inline_keyboard: [[{ text: OPEN_MINIAPP_TEXT, web_app: { url: miniAppUrl } }]],
      },
    });
  });

  bot.on("message:text", (ctx) => ctx.reply(POINT_TO_START_TEXT));

  bot.catch(({ error, ctx }) => {
    console.error(`[relay] telegram update ${ctx.update.update_id} failed`, error);
  });

  return {
    botUsername,

    async canReach(handle) {
      return chats.findByHandle(handle) !== null;
    },

    async canReachWearer(uid) {
      return chats.findByUid(uid) !== null;
    },

    async sendMessage({ toHandle, text }) {
      const sent = await bot.api.sendMessage(chatIdFor(toHandle), text);
      return { messageId: sent.message_id };
    },

    async sendToWearer(uid, text) {
      const chat = chats.findByUid(uid);
      if (chat === null) return false;
      await bot.api.sendMessage(chat.chatId, text);
      return true;
    },

    async start() {
      if (miniAppUrl !== null) {
        await bot.api
          .setChatMenuButton({
            menu_button: { type: "web_app", text: OPEN_MINIAPP_TEXT, web_app: { url: miniAppUrl } },
          })
          .catch((error: unknown) => {
            console.error(`[relay] telegram menu button not set: ${errorMessage(error)}`);
          });
      }
      return bot.start();
    },

    stop: () => bot.stop(),
  };
}
