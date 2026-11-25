import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { type FakeDeps, fakeDeps } from "../testing";
import { createTelegramChatStore, type TelegramChatStore } from "./telegram-chats";

let db: Database;
let deps: FakeDeps;
let chats: TelegramChatStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-25T10:00:00.000Z");
  chats = createTelegramChatStore(db, deps);
});

const ALEX_CHAT = { telegramUserId: 501, chatId: 501, handle: "AlexChen", firstName: "Alex" };

describe("telegram chat store", () => {
  test("an upserted chat is found by handle and by user id", () => {
    chats.upsert(ALEX_CHAT);
    const stored = { telegramUserId: 501, chatId: 501, handle: "alexchen", firstName: "Alex" };
    expect(chats.findByHandle("alexchen")).toEqual(stored);
    expect(chats.findByUserId(501)).toEqual(stored);
  });

  test("finding by handle ignores case and a leading @", () => {
    chats.upsert(ALEX_CHAT);
    expect(chats.findByHandle("@ALEXCHEN")?.telegramUserId).toBe(501);
    expect(chats.findByHandle(" @AlexChen ")?.telegramUserId).toBe(501);
  });

  test("unknown handles and ids find nothing", () => {
    chats.upsert(ALEX_CHAT);
    expect(chats.findByHandle("elena_tonx")).toBe(null);
    expect(chats.findByUserId(999)).toBe(null);
  });

  test("a user without a handle is stored and found by id only", () => {
    chats.upsert({ telegramUserId: 600, chatId: 600, handle: undefined, firstName: "Nomad" });
    expect(chats.findByUserId(600)).toEqual({
      telegramUserId: 600,
      chatId: 600,
      handle: undefined,
      firstName: "Nomad",
    });
  });

  test("a user who changes handle is found only by the new one and keeps started_at", () => {
    chats.upsert(ALEX_CHAT);
    deps.advance(60_000);
    chats.upsert({ ...ALEX_CHAT, handle: "alex_sequoia", firstName: "Alexander" });

    expect(chats.findByHandle("alexchen")).toBe(null);
    expect(chats.findByHandle("alex_sequoia")).toEqual({
      telegramUserId: 501,
      chatId: 501,
      handle: "alex_sequoia",
      firstName: "Alexander",
    });
    expect(
      db
        .prepare("SELECT started_at, updated_at FROM telegram_chats WHERE telegram_user_id = 501")
        .get(),
    ).toEqual({ started_at: "2026-11-25T10:00:00.000Z", updated_at: "2026-11-25T10:01:00.000Z" });
  });

  test("a handle that moves to another user is cleared from the old row", () => {
    chats.upsert(ALEX_CHAT);
    chats.upsert({ telegramUserId: 777, chatId: 777, handle: "@alexchen", firstName: "New Alex" });

    expect(chats.findByHandle("alexchen")).toEqual({
      telegramUserId: 777,
      chatId: 777,
      handle: "alexchen",
      firstName: "New Alex",
    });
    expect(chats.findByUserId(501)).toEqual({
      telegramUserId: 501,
      chatId: 501,
      handle: undefined,
      firstName: "Alex",
    });
  });
});
