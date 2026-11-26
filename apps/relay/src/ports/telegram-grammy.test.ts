import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { createTelegramChatStore, type TelegramChatStore } from "../stores/telegram-chats";
import { fakeDeps } from "../testing";
import {
  type InterceptedBot,
  interceptedBot,
  type RecordedCall,
  TEST_BOT_USERNAME,
  textUpdate,
  tgUser,
} from "./intercepted-bot";
import { createGrammyTelegram, type GrammyTelegram } from "./telegram-grammy";

const ALEX = tgUser(501, "Alex", "AlexChen");
const WELCOME =
  "Backchannel coaches you through the conversations you have on your glasses. " +
  "Your briefs and recaps arrive here.";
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

  test("/start with a payload still sends the welcome", async () => {
    await intercepted.bot.handleUpdate(textUpdate(ALEX, "/start hello"));
    expect(calls).toEqual([
      { method: "sendMessage", payload: { chat_id: 501, text: `${WELCOME} ${NO_MINIAPP}` } },
    ]);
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
