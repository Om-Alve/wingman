import { beforeEach, expect, test } from "vitest";
import { OWNER_UID } from "../config";
import { openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import type { TelegramBot } from "../ports/telegram-bot";
import { type FakeDeps, fakeDeps } from "../testing";
import { createTelegramAccounts, type TelegramAccounts } from "./accounts";
import { CODE_TTL_MS, createChatStore } from "./chats";

type Sent = { chatId: string; text: string };

let deps: FakeDeps;
let sent: Sent[];
let accounts: TelegramAccounts;

const fakeBot = (): TelegramBot => ({
  chat: (chatId) => ({
    async send(text) {
      sent.push({ chatId, text });
    },
  }),
  username: async () => "wingman_bot",
  setWebhook: async () => {},
});

const start = (text: string, chatId: number, type = "private") => ({
  update_id: 1,
  message: { message_id: 1, text, chat: { id: chatId, type } },
});

function setUp(ownerChatId: string | null) {
  const db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-30T10:00:00.000Z", {
    ids: ["u_ada", "u_bo"],
    tokens: ["tok_ada", "tok_bo", "code_1", "code_2", "code_3"],
  });
  const pairing = createPairing(db, deps);
  pairing.signUp("Ada");
  pairing.signUp("Bo");
  pairing.ensureUser(OWNER_UID, "Om");
  sent = [];
  accounts = createTelegramAccounts({
    bot: fakeBot(),
    store: createChatStore(db, deps),
    ownerChatId,
    webhookSecret: "secret",
  });
}

beforeEach(() => setUp("42"));

test("Start with a fresh code connects the wearer's chat and says so", async () => {
  expect(accounts.status("u_ada")).toEqual({ state: "disconnected" });
  expect(await accounts.connectUrl("u_ada")).toBe("https://t.me/wingman_bot?start=code_1");
  await accounts.receive(start("/start code_1", 1001));
  expect(accounts.status("u_ada")).toEqual({ state: "connected" });
  expect(sent).toEqual([
    { chatId: "1001", text: "Connected. Wingman will send your debriefs here." },
  ]);
  await accounts.port("u_ada")?.send("debrief");
  expect(sent.at(-1)).toEqual({ chatId: "1001", text: "debrief" });
  accounts.disconnect("u_ada");
  expect(accounts.port("u_ada")).toBeNull();
});

test("a used or expired code connects nothing and asks the wearer to start again", async () => {
  await accounts.connectUrl("u_ada");
  await accounts.receive(start("/start code_1", 1001));
  await accounts.receive(start("/start code_1", 2002));
  await accounts.connectUrl("u_bo");
  deps.advance(CODE_TTL_MS + 1);
  await accounts.receive(start("/start code_2", 2002));
  expect(accounts.status("u_bo")).toEqual({ state: "disconnected" });
  expect(sent.filter((s) => s.chatId === "2002")).toHaveLength(2);
  expect(sent.at(-1)?.text).toMatch(/expired/);
});

test("anything but a private Start with a code is ignored and nothing throws", async () => {
  await accounts.connectUrl("u_ada");
  for (const update of [
    null,
    "junk",
    {},
    { message: { text: 5 } },
    start("hello", 1001),
    start("/start", 1001),
    start("/start code_1", -5, "group"),
  ]) {
    await accounts.receive(update);
  }
  expect(sent).toEqual([]);
  expect(accounts.status("u_ada")).toEqual({ state: "disconnected" });
});

test("a wearer's debrief only ever goes to their own chat, the dev wearer's to .env's", async () => {
  await accounts.connectUrl("u_ada");
  await accounts.receive(start("/start code_1", 1001));
  expect(accounts.port("u_bo")).toBeNull();
  await accounts.connectUrl("u_bo");
  await accounts.receive(start("/start code_2", 2002));
  sent = [];
  await accounts.port("u_ada")?.send("a");
  await accounts.port("u_bo")?.send("b");
  await accounts.port(OWNER_UID)?.send("o");
  expect(sent).toEqual([
    { chatId: "1001", text: "a" },
    { chatId: "2002", text: "b" },
    { chatId: "42", text: "o" },
  ]);
  expect(accounts.port("u_nobody")).toBeNull();
});

test("without a chat in .env the dev wearer has none until they connect one", async () => {
  setUp(null);
  expect(accounts.port(OWNER_UID)).toBeNull();
  expect(accounts.status(OWNER_UID)).toEqual({ state: "disconnected" });
});
