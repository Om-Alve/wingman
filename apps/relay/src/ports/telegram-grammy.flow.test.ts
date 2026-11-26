import type { ServerMessage } from "@backchannel/shared";
import { expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createIntentService } from "../intents/service";
import { createIntroWorkflow } from "../intros/workflow";
import { createPlanExecution } from "../plans/execution";
import { createContactStore } from "../stores/contacts";
import { createIntroStore } from "../stores/intros";
import { createPlanStore } from "../stores/plans";
import { createTelegramChatStore } from "../stores/telegram-chats";
import { ALEX, ELENA, fakeDeps, NO_DEBRIEFS, recordingSession } from "../testing";
import { createFakeCalendar } from "./calendar";
import { createFakeCrm } from "./crm";
import {
  callbackUpdate,
  interceptedBot,
  TEST_BOT_USERNAME,
  textUpdate,
  tgUser,
} from "./intercepted-bot";
import { createRuleBasedLlm } from "./llm";
import { createGrammyTelegram } from "./telegram-grammy";

const UID = "u_wearer";
const INTRO_ID = "7b0e6f2c-4a59-4c1e-9d3b-2f8a1c5e6d70";
const ELENA_TG = tgUser(401, "Elena", "elena_tonx");
const ALEX_TG = tgUser(501, "Alex", "alexchen");
const OPT_IN_TEXT = "Want an intro to Elena (TonX) re: G2 distribution?";
const INTRO_TEXT =
  "Elena, meet Alex (Partner at Sequoia). Alex, meet Elena (Head of Ecosystem at TonX). " +
  "You two should talk about G2 distribution.";

test("a target who had not started the bot opens the invite, gets the card, and accepts", async () => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z", { ids: [INTRO_ID, "p_1"] });
  const contacts = createContactStore(db, deps);
  const intros = createIntroStore(db, deps);
  const plans = createPlanStore(db, deps);
  const crm = createFakeCrm();
  const llm = createRuleBasedLlm();
  const { bot, calls } = interceptedBot();
  const telegram = createGrammyTelegram({
    bot,
    botUsername: TEST_BOT_USERNAME,
    chats: createTelegramChatStore(db, deps),
    miniAppUrl: null,
  });
  const calendar = createFakeCalendar({ now: deps.now });
  const notified: [string, ServerMessage][] = [];
  const execution = createPlanExecution({
    ...NO_DEBRIEFS,
    plans,
    intros,
    contacts,
    telegram,
    crm,
    calendar,
    now: deps.now,
    timeZone: "Asia/Dubai",
    notify: (uid, message) => {
      notified.push([uid, message]);
    },
    refreshRadar: async () => undefined,
  });
  const workflow = createIntroWorkflow({ intros, plans, telegram, crm, llm, execution });
  telegram.onOptInAnswer(workflow.answerOptIn);
  telegram.onInviteOpened(workflow.openInvite);
  contacts.upsert(UID, ELENA);
  contacts.upsert(UID, ALEX);
  await bot.handleUpdate(textUpdate(ELENA_TG, "/start"));
  calls.length = 0;

  const planned = await createIntentService({
    llm,
    contacts,
    intros,
    plans,
    calendar,
    newId: deps.newId,
    now: deps.now,
    timeZone: "Asia/Dubai",
    deckUrl: null,
  }).handleUtterance(UID, "Intro Elena to Alex about G2 distribution", recordingSession());
  expect(planned?.type).toBe("plan");
  expect(await execution.execute(UID, "p_1", ["tg_opt_in", "notion_log"])).toEqual({
    type: "executed",
    planId: "p_1",
    results: [
      {
        itemId: "tg_opt_in",
        ok: false,
        detail: `@alexchen has not started the bot. Share https://t.me/bc_demo_bot?start=intro_${INTRO_ID}`,
      },
      { itemId: "notion_log", ok: true },
    ],
  });
  expect(calls).toEqual([]);

  await bot.handleUpdate(textUpdate(ALEX_TG, `/start intro_${INTRO_ID}`));
  expect(calls).toEqual([
    {
      method: "sendMessage",
      payload: {
        chat_id: 501,
        text: OPT_IN_TEXT,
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
  expect(intros.get(INTRO_ID)).toMatchObject({ status: "PENDING_OPT_IN", telegramMessageId: 42 });
  calls.length = 0;

  await bot.handleUpdate(
    callbackUpdate(ALEX_TG, `intro:${INTRO_ID}:y`, { messageId: 42, text: OPT_IN_TEXT }),
  );
  expect(calls).toEqual([
    { method: "sendMessage", payload: { chat_id: 501, text: INTRO_TEXT } },
    { method: "sendMessage", payload: { chat_id: 401, text: INTRO_TEXT } },
    {
      method: "answerCallbackQuery",
      payload: { callback_query_id: "cb_1", text: "Connected. I sent you both an intro." },
    },
    {
      method: "editMessageText",
      payload: {
        chat_id: 501,
        message_id: 42,
        text: `${OPT_IN_TEXT}\n\nConnected. I sent you both an intro.`,
        reply_markup: { inline_keyboard: [] },
      },
    },
  ]);
  expect(intros.get(INTRO_ID)?.status).toBe("CONNECTED");
  expect(crm.rows.map((row) => row.status)).toEqual(["CONNECTED"]);
  expect(notified.map(([uid, message]) => [uid, message.type])).toEqual([
    [UID, "intro_update"],
    [UID, "intro_update"],
  ]);
});
