import { Buffer } from "node:buffer";
import { normalizeHandle } from "@backchannel/shared";
import type { Bot, Context } from "grammy";
import type { TelegramChatStore } from "../stores/telegram-chats";
import type { InviteHandler, OptInAnswer, OptInHandler, TelegramPort } from "./telegram";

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
  "Backchannel lets people you know introduce you to people they meet, and it asks you first. " +
  "Intros you are invited to will arrive here.";
export const NO_MINIAPP_TEXT =
  "The Backchannel Mini App opens from here once the relay has a public HTTPS URL.";
export const OPEN_MINIAPP_TEXT = "Open Backchannel";
export const POINT_TO_START_TEXT = "Send /start to see what this bot does.";
export const UNKNOWN_ACTION_TEXT = "Unknown action";
export const ANSWER_FAILED_TEXT = "Something went wrong. Try again.";

const CALLBACK_DATA_MAX_BYTES = 64;
const START_PARAM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const OPT_IN_DATA_PATTERN = /^intro:([^:]+):([yn])$/;
const INVITE_PAYLOAD_PATTERN = /^intro_([A-Za-z0-9_-]+)$/;

export function optInCallbackData(introId: string, accepted: boolean): string {
  const data = `intro:${introId}:${accepted ? "y" : "n"}`;
  if (Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) {
    throw new Error(`Callback data for intro ${introId} exceeds Telegram's 64-byte limit`);
  }
  return data;
}

export function parseOptInCallbackData(data: string): OptInAnswer | null {
  const match = OPT_IN_DATA_PATTERN.exec(data);
  if (match === null) return null;
  const [, introId, answer] = match;
  return introId === undefined ? null : { introId, accepted: answer === "y" };
}

export function inviteStartParam(introId: string): string {
  const param = `intro_${introId}`;
  if (!START_PARAM_PATTERN.test(param)) {
    throw new Error(`Intro id ${introId} cannot be a Telegram start parameter`);
  }
  return param;
}

export function parseInvitePayload(payload: string): string | null {
  return INVITE_PAYLOAD_PATTERN.exec(payload)?.[1] ?? null;
}

function messageText(ctx: Context): string | undefined {
  const message = ctx.callbackQuery?.message;
  return message !== undefined && "text" in message ? message.text : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createGrammyTelegram({
  bot,
  botUsername,
  chats,
  miniAppUrl,
}: GrammyTelegramDeps): GrammyTelegram {
  let optInHandler: OptInHandler | null = null;
  let inviteHandler: InviteHandler | null = null;

  function chatIdFor(handle: string): number {
    const chat = chats.findByHandle(handle);
    if (chat === null) throw new Error(`@${normalizeHandle(handle)} has not started the bot`);
    return chat.chatId;
  }

  function answerOptIn(answer: OptInAnswer): Promise<{ reply: string }> {
    if (optInHandler === null) throw new Error("No opt-in answer handler is registered");
    return optInHandler(answer);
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

  bot.on("callback_query:data", async (ctx) => {
    const answer = parseOptInCallbackData(ctx.callbackQuery.data);
    if (answer === null) {
      await ctx.answerCallbackQuery(UNKNOWN_ACTION_TEXT);
      return;
    }
    let reply: string;
    try {
      ({ reply } = await answerOptIn(answer));
    } catch (cause) {
      console.error(`[relay] telegram opt-in answer for intro ${answer.introId} failed`, cause);
      await ctx.answerCallbackQuery(ANSWER_FAILED_TEXT);
      return;
    }
    await ctx.answerCallbackQuery(reply);
    const original = messageText(ctx);
    if (original !== undefined) {
      await ctx.editMessageText(`${original}\n\n${reply}`, {
        reply_markup: { inline_keyboard: [] },
      });
    }
  });

  bot.command("start", async (ctx) => {
    const introId = parseInvitePayload(ctx.match);
    if (introId === null) {
      if (miniAppUrl === null) {
        await ctx.reply(`${WELCOME_TEXT} ${NO_MINIAPP_TEXT}`);
        return;
      }
      await ctx.reply(WELCOME_TEXT, {
        reply_markup: {
          inline_keyboard: [[{ text: OPEN_MINIAPP_TEXT, web_app: { url: miniAppUrl } }]],
        },
      });
      return;
    }
    if (inviteHandler === null) throw new Error("No invite handler is registered");
    const { reply } = await inviteHandler({ introId, handle: ctx.from?.username });
    if (reply !== null) await ctx.reply(reply);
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

    async sendOptIn({ introId, toHandle, text }) {
      const inline_keyboard = [
        [
          { text: "Accept intro", callback_data: optInCallbackData(introId, true) },
          { text: "Not now", callback_data: optInCallbackData(introId, false) },
        ],
      ];
      const sent = await bot.api.sendMessage(chatIdFor(toHandle), text, {
        reply_markup: { inline_keyboard },
      });
      return { messageId: sent.message_id };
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

    inviteLink(introId) {
      return `https://t.me/${botUsername}?start=${inviteStartParam(introId)}`;
    },

    onOptInAnswer(handler) {
      optInHandler = handler;
    },

    onInviteOpened(handler) {
      inviteHandler = handler;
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
