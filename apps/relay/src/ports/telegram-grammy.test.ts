import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { createTelegramChatStore, type TelegramChatStore } from "../stores/telegram-chats";
import { fakeDeps } from "../testing";
import {
  callbackUpdate,
  type InterceptedBot,
  interceptedBot,
  type RecordedCall,
  TEST_BOT_USERNAME,
  textUpdate,
  tgUser,
} from "./intercepted-bot";
import { createGrammyTelegram, type GrammyTelegram } from "./telegram-grammy";

const INTRO_ID = "7b0e6f2c-4a59-4c1e-9d3b-2f8a1c5e6d70";
const ALEX = tgUser(501, "Alex", "AlexChen");
const CARD_TEXT = "Want an intro to Elena (TonX) re: G2 distribution?";
const CARD = { messageId: 41, text: CARD_TEXT };
const WELCOME =
  "Backchannel lets people you know introduce you to people they meet, and it asks you first. " +
  "Intros you are invited to will arrive here.";
const NO_MINIAPP =
  "The Backchannel Mini App opens from here once the relay has a public HTTPS URL.";
const MINIAPP_URL = "https://bc.trycloudflare.com/miniapp/";

let intercepted: InterceptedBot;
let calls: RecordedCall[];
let db: Database;
let chats: TelegramChatStore;
let telegram: GrammyTelegram;

beforeEach(() => {
  intercepted = interceptedBot();
  calls = intercepted.calls;
  db = openDatabase(":memory:");
  chats = createTelegramChatStore(db, fakeDeps("2026-11-25T10:00:00.000Z"));
  telegram = createGrammyTelegram({
    bot: intercepted.bot,
    botUsername: TEST_BOT_USERNAME,
    chats,
    miniAppUrl: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function started(): Promise<void> {
  await intercepted.bot.handleUpdate(textUpdate(ALEX, "/start"));
  calls.length = 0;
}

function answeringWith(reply: string): void {
  telegram.onOptInAnswer(async (answer) => {
    calls.push({ method: "handler", payload: answer });
    return { reply };
  });
}

describe("grammY Telegram adapter", () => {
  test("/start registers the chat and, with no public URL, sends the welcome with no markup", async () => {
    await intercepted.bot.handleUpdate(textUpdate(ALEX, "/start"));
    expect(chats.findByUserId(501)).toEqual({
      telegramUserId: 501,
      chatId: 501,
      handle: "alexchen",
      firstName: "Alex",
    });
    expect(calls).toEqual([
      { method: "sendMessage", payload: { chat_id: 501, text: `${WELCOME} ${NO_MINIAPP}` } },
    ]);
  });

  test("canReach is false before /start and true after", async () => {
    expect(await telegram.canReach("@AlexChen")).toBe(false);
    await started();
    expect(await telegram.canReach("@AlexChen")).toBe(true);
  });

  test("canReachWearer follows the wearer's linked Telegram account to its chat", async () => {
    const pairing = createPairing(db, {
      ...fakeDeps("2026-11-25T10:00:00.000Z"),
      randomCode: () => "123456",
      randomToken: () => "token",
    });
    pairing.upsertUser({
      uid: "tg:501",
      name: "Alex",
      telegram: { userId: 501, handle: "AlexChen" },
    });
    pairing.ensureUser("dev:ada", "Ada");
    expect(await telegram.canReachWearer("tg:501")).toBe(false);
    await started();
    expect(await telegram.canReachWearer("tg:501")).toBe(true);
    expect(await telegram.canReachWearer("dev:ada")).toBe(false);
    expect(await telegram.canReachWearer("nobody")).toBe(false);
  });

  test("sendToWearer messages the linked chat, and is false without one", async () => {
    const pairing = createPairing(db, {
      ...fakeDeps("2026-11-25T10:00:00.000Z"),
      randomCode: () => "123456",
      randomToken: () => "token",
    });
    pairing.upsertUser({
      uid: "tg:501",
      name: "Alex",
      telegram: { userId: 501, handle: "AlexChen" },
    });
    expect(await telegram.sendToWearer("tg:501", "Debrief: Tim")).toBe(false);
    await started();
    expect(await telegram.sendToWearer("tg:501", "Debrief: Tim")).toBe(true);
    expect(calls).toEqual([
      { method: "sendMessage", payload: { chat_id: 501, text: "Debrief: Tim" } },
    ]);
  });

  test("sendOptIn sends one card with Accept and Not now buttons in one row", async () => {
    await started();
    expect(
      await telegram.sendOptIn({ introId: INTRO_ID, toHandle: "alexchen", text: CARD_TEXT }),
    ).toEqual({ messageId: 42 });
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: {
          chat_id: 501,
          text: CARD_TEXT,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "Accept intro", callback_data: `intro:${INTRO_ID}:y` },
                { text: "Not now", callback_data: `intro:${INTRO_ID}:n` },
              ],
            ],
          },
        },
      },
    ]);
  });

  test("sendOptIn refuses an intro id whose callback data passes 64 bytes", async () => {
    await started();
    const longId = "x".repeat(57);
    await expect(
      telegram.sendOptIn({ introId: longId, toHandle: "alexchen", text: CARD_TEXT }),
    ).rejects.toThrow(`Callback data for intro ${longId} exceeds Telegram's 64-byte limit`);
    expect(calls).toEqual([]);
  });

  test("sendMessage sends plain text with no parse mode", async () => {
    await started();
    expect(await telegram.sendMessage({ toHandle: "@alexchen", text: "Meet *Elena*" })).toEqual({
      messageId: 42,
    });
    expect(calls).toEqual([
      { method: "sendMessage", payload: { chat_id: 501, text: "Meet *Elena*" } },
    ]);
  });

  test("sendMessage to a handle that has not started the bot throws", async () => {
    await expect(telegram.sendMessage({ toHandle: "@Nobody", text: "Hi" })).rejects.toThrow(
      "@nobody has not started the bot",
    );
    expect(calls).toEqual([]);
  });

  test("an Accept tap answers the handler's reply and edits the keyboard away", async () => {
    await started();
    answeringWith("Connected. I sent you both an intro.");
    await intercepted.bot.handleUpdate(callbackUpdate(ALEX, `intro:${INTRO_ID}:y`, CARD));
    expect(calls).toEqual([
      { method: "handler", payload: { introId: INTRO_ID, accepted: true } },
      {
        method: "answerCallbackQuery",
        payload: { callback_query_id: "cb_1", text: "Connected. I sent you both an intro." },
      },
      {
        method: "editMessageText",
        payload: {
          chat_id: 501,
          message_id: 41,
          text: `${CARD_TEXT}\n\nConnected. I sent you both an intro.`,
          reply_markup: { inline_keyboard: [] },
        },
      },
    ]);
  });

  test("a Not now tap passes accepted false", async () => {
    await started();
    answeringWith("No problem. I will let them know.");
    await intercepted.bot.handleUpdate(callbackUpdate(ALEX, `intro:${INTRO_ID}:n`, CARD));
    expect(calls.slice(0, 2)).toEqual([
      { method: "handler", payload: { introId: INTRO_ID, accepted: false } },
      {
        method: "answerCallbackQuery",
        payload: { callback_query_id: "cb_1", text: "No problem. I will let them know." },
      },
    ]);
  });

  test("a tap whose handler throws asks for another try and keeps the keyboard", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await started();
    telegram.onOptInAnswer(() => Promise.reject(new Error("db locked")));
    await intercepted.bot.handleUpdate(callbackUpdate(ALEX, `intro:${INTRO_ID}:y`, CARD));
    expect(calls).toEqual([
      {
        method: "answerCallbackQuery",
        payload: { callback_query_id: "cb_1", text: "Something went wrong. Try again." },
      },
    ]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  test("a tap with unknown data answers Unknown action", async () => {
    await started();
    answeringWith("never");
    await intercepted.bot.handleUpdate(callbackUpdate(ALEX, "vote:42", CARD));
    expect(calls).toEqual([
      {
        method: "answerCallbackQuery",
        payload: { callback_query_id: "cb_1", text: "Unknown action" },
      },
    ]);
  });

  test("/start intro_<id> passes the sender's handle and sends a non-null reply", async () => {
    const events: unknown[] = [];
    telegram.onInviteOpened(async (event) => {
      events.push(event);
      return { reply: "This invite is for someone else." };
    });
    await intercepted.bot.handleUpdate(textUpdate(ALEX, `/start intro_${INTRO_ID}`));
    expect(events).toEqual([{ introId: INTRO_ID, handle: "AlexChen" }]);
    expect(await telegram.canReach("alexchen")).toBe(true);
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: { chat_id: 501, text: "This invite is for someone else." },
      },
    ]);
  });

  test("/start intro_<id> with a null reply sends nothing more", async () => {
    telegram.onInviteOpened(async () => ({ reply: null }));
    await intercepted.bot.handleUpdate(textUpdate(ALEX, `/start intro_${INTRO_ID}`));
    expect(calls).toEqual([]);
  });

  test("/start from a user without a handle passes an undefined handle", async () => {
    const events: unknown[] = [];
    telegram.onInviteOpened(async (event) => {
      events.push(event);
      return { reply: null };
    });
    await intercepted.bot.handleUpdate(
      textUpdate(tgUser(600, "Nomad"), `/start intro_${INTRO_ID}`),
    );
    expect(events).toEqual([{ introId: INTRO_ID, handle: undefined }]);
  });

  test("any other text points to /start", async () => {
    await intercepted.bot.handleUpdate(textUpdate(ALEX, "hello?"));
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: { chat_id: 501, text: "Send /start to see what this bot does." },
      },
    ]);
  });

  test("inviteLink is the bot's start deep link", () => {
    expect(telegram.inviteLink(INTRO_ID)).toBe(
      `https://t.me/bc_demo_bot?start=intro_7b0e6f2c-4a59-4c1e-9d3b-2f8a1c5e6d70`,
    );
  });

  test("inviteLink refuses an id Telegram does not allow in a start parameter", () => {
    expect(() => telegram.inviteLink("not ok")).toThrow(
      "Intro id not ok cannot be a Telegram start parameter",
    );
  });
});

describe("grammY Telegram adapter with a Mini App URL", () => {
  beforeEach(() => {
    intercepted = interceptedBot();
    calls = intercepted.calls;
    telegram = createGrammyTelegram({
      bot: intercepted.bot,
      botUsername: TEST_BOT_USERNAME,
      chats,
      miniAppUrl: MINIAPP_URL,
    });
  });

  test("/start sends the welcome with one Open Backchannel web_app button", async () => {
    await intercepted.bot.handleUpdate(textUpdate(ALEX, "/start"));
    expect(calls).toEqual([
      {
        method: "sendMessage",
        payload: {
          chat_id: 501,
          text: WELCOME,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "Open Backchannel",
                  web_app: { url: "https://bc.trycloudflare.com/miniapp/" },
                },
              ],
            ],
          },
        },
      },
    ]);
  });

  test("start sets the web_app menu button once, then polls", async () => {
    const polling = vi.spyOn(intercepted.bot, "start").mockResolvedValue(undefined);
    await telegram.start();
    expect(calls).toEqual([
      {
        method: "setChatMenuButton",
        payload: {
          menu_button: {
            type: "web_app",
            text: "Open Backchannel",
            web_app: { url: "https://bc.trycloudflare.com/miniapp/" },
          },
        },
      },
    ]);
    expect(polling).toHaveBeenCalledTimes(1);
  });

  test("a failed setChatMenuButton is logged and polling still starts", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const polling = vi.spyOn(intercepted.bot, "start").mockResolvedValue(undefined);
    intercepted.bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === "setChatMenuButton") throw new Error("Bad Request: invalid url");
      return prev(method, payload, signal);
    });
    await telegram.start();
    expect(polling).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls).toEqual([
      ["[relay] telegram menu button not set: Bad Request: invalid url"],
    ]);
  });
});

test("without a Mini App URL, start does not touch the menu button", async () => {
  const polling = vi.spyOn(intercepted.bot, "start").mockResolvedValue(undefined);
  await telegram.start();
  expect(calls).toEqual([]);
  expect(polling).toHaveBeenCalledTimes(1);
});
