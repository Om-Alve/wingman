import type { ActionPlan, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { type CrmPort, createFakeCrm, type FakeCrm } from "../ports/crm";
import { createRuleBasedLlm } from "../ports/llm";
import { createFakeTelegram, type FakeTelegram, type TelegramPort } from "../ports/telegram";
import { createIntroStore, type IntroStore } from "../stores/intros";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { createIntroWorkflow, type IntroWorkflow } from "./workflow";

const UID = "u_wearer";
const AT = "2026-11-25T09:00:00.000Z";
const OPT_IN_TEXT = "Want an intro to Elena (TonX) re: G2 distribution?";
const INTRO_TEXT =
  "Elena, meet Alex (Partner at Sequoia). Alex, meet Elena (Head of Ecosystem at TonX). " +
  "You two should talk about G2 distribution.";
const BOTH = ["tg_opt_in", "notion_log"];

const PLAN: ActionPlan = {
  id: "p_1",
  kind: "WARM_INTRO",
  title: "Intro Elena -> Alex",
  items: [
    {
      id: "tg_opt_in",
      enabled: true,
      action: { kind: "TG_OPT_IN", to: "alexchen", text: OPT_IN_TEXT },
    },
    {
      id: "notion_log",
      enabled: true,
      action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
    },
  ],
};

const summary = (status: string) => ({
  id: "i_1",
  personAName: "Elena Volkova",
  personBName: "Alex Chen",
  context: "G2 distribution",
  status,
  updatedAt: AT,
});

let intros: IntroStore;
let plans: PlanStore;
let telegram: FakeTelegram;
let crm: FakeCrm;
let notified: [string, ServerMessage][];
let refreshed: string[];

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps(AT, { ids: ["i_1", "i_2"] });
  intros = createIntroStore(db, deps);
  plans = createPlanStore(db, deps);
  telegram = createFakeTelegram({ reachable: ["alexchen", "elena_tonx"] });
  crm = createFakeCrm();
  notified = [];
  refreshed = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

function workflow(
  overrides: { telegram?: TelegramPort; crm?: CrmPort; personA?: typeof ELENA } = {},
): IntroWorkflow {
  const intro = intros.createDraft({
    requesterUid: UID,
    personA: overrides.personA ?? ELENA,
    personB: ALEX,
    context: "G2 distribution",
  });
  plans.save({ uid: UID, introId: intro.id, plan: PLAN });
  const port = overrides.telegram ?? telegram;
  const created = createIntroWorkflow({
    intros,
    plans,
    telegram: port,
    crm: overrides.crm ?? crm,
    llm: createRuleBasedLlm(),
    notify: (uid, message) => {
      notified.push([uid, message]);
    },
    refreshRadar: async (uid) => {
      refreshed.push(uid);
    },
  });
  port.onOptInAnswer(created.answerOptIn);
  port.onInviteOpened(created.openInvite);
  return created;
}

async function sent(overrides: Parameters<typeof workflow>[0] = {}): Promise<IntroWorkflow> {
  const flow = workflow(overrides);
  await flow.execute(UID, "p_1", BOTH);
  notified = [];
  refreshed = [];
  return flow;
}

describe("execute", () => {
  test("sends the opt-in, logs the CRM row, and announces the pending intro", async () => {
    const result = await workflow().execute(UID, "p_1", BOTH);

    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        { itemId: "tg_opt_in", ok: true },
        { itemId: "notion_log", ok: true },
      ],
    });
    expect(telegram.outbox).toEqual([
      { kind: "opt_in", toHandle: "alexchen", text: OPT_IN_TEXT, introId: "i_1", messageId: 1 },
    ]);
    expect(crm.rows).toEqual([
      {
        rowId: "row_1",
        introId: "i_1",
        personAName: "Elena Volkova",
        personBName: "Alex Chen",
        context: "G2 distribution",
        status: "PENDING_OPT_IN",
      },
    ]);
    expect(intros.get("i_1")).toMatchObject({
      status: "PENDING_OPT_IN",
      telegramMessageId: 1,
      notionRowId: "row_1",
    });
    expect(notified).toEqual([[UID, { type: "intro_update", intro: summary("PENDING_OPT_IN") }]]);
    expect(refreshed).toEqual([UID]);
  });

  test("an unknown plan is not_found", async () => {
    expect(await workflow().execute(UID, "p_missing", BOTH)).toEqual({
      type: "error",
      code: "not_found",
      message: 'No plan "p_missing"',
    });
  });

  test("a plan runs once and a repeat says Already sent", async () => {
    const flow = workflow();
    await flow.execute(UID, "p_1", BOTH);
    expect(await flow.execute(UID, "p_1", BOTH)).toEqual({
      type: "error",
      code: "bad_message",
      message: "Already sent",
    });
    expect(telegram.outbox).toHaveLength(1);
    expect(crm.rows).toHaveLength(1);
  });

  test("an unreachable target gets an invite link and the intro stays DRAFT", async () => {
    const unreachable = createFakeTelegram({ reachable: [] });
    const result = await workflow({ telegram: unreachable }).execute(UID, "p_1", ["tg_opt_in"]);

    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        {
          itemId: "tg_opt_in",
          ok: false,
          detail:
            "@alexchen has not started the bot. Share https://t.me/backchannel_demo_bot?start=intro_i_1",
        },
      ],
    });
    expect(intros.get("i_1")?.status).toBe("DRAFT");
    expect(unreachable.outbox).toEqual([]);
    expect(notified).toEqual([]);
    expect(refreshed).toEqual([]);
  });

  test("runs selected items in plan order and ignores ids the plan does not contain", async () => {
    const result = await workflow().execute(UID, "p_1", ["forged", "notion_log", "tg_opt_in"]);
    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        { itemId: "tg_opt_in", ok: true },
        { itemId: "notion_log", ok: true },
      ],
    });
  });

  test("only the CRM log leaves the intro DRAFT and sends no opt-in", async () => {
    const result = await workflow().execute(UID, "p_1", ["notion_log"]);
    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "notion_log", ok: true }],
    });
    expect(crm.rows.map((row) => row.status)).toEqual(["DRAFT"]);
    expect(intros.get("i_1")).toMatchObject({ status: "DRAFT", notionRowId: "row_1" });
    expect(telegram.outbox).toEqual([]);
    expect(notified).toEqual([]);
  });

  test("an executor that throws fails its item and the others still run", async () => {
    const broken: TelegramPort = {
      ...telegram,
      sendOptIn: () => Promise.reject(new Error("telegram down")),
    };
    const result = await workflow({ telegram: broken }).execute(UID, "p_1", BOTH);
    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        { itemId: "tg_opt_in", ok: false, detail: "Failed: telegram down" },
        { itemId: "notion_log", ok: true },
      ],
    });
    expect(crm.rows.map((row) => row.status)).toEqual(["DRAFT"]);
    expect(intros.get("i_1")?.status).toBe("DRAFT");
  });

  test("actions that later units own report Not available yet", async () => {
    const flow = workflow();
    const followUp: ActionPlan = {
      id: "p_2",
      kind: "FOLLOW_UP",
      title: "Follow up with Elena",
      items: [
        { id: "tg", enabled: true, action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Deck" } },
        {
          id: "save",
          enabled: true,
          action: { kind: "NOTION_SAVE_CONTACT", name: "Elena", note: "Pilot" },
        },
        {
          id: "hold",
          enabled: true,
          action: {
            kind: "GCAL_HOLD",
            title: "Coffee",
            startIso: "2026-11-26T11:00:00.000Z",
            endIso: "2026-11-26T11:30:00.000Z",
            free: true,
          },
        },
        { id: "opt_in", enabled: true, action: { kind: "TG_OPT_IN", to: "alexchen", text: "Hi" } },
      ],
    };
    plans.save({ uid: UID, introId: null, plan: followUp });

    expect(await flow.execute(UID, "p_2", ["tg", "save", "hold", "opt_in"])).toEqual({
      type: "executed",
      planId: "p_2",
      results: [
        { itemId: "tg", ok: false, detail: "Not available yet" },
        { itemId: "save", ok: false, detail: "Not available yet" },
        { itemId: "hold", ok: false, detail: "Not available yet" },
        { itemId: "opt_in", ok: false, detail: "Failed: This plan has no intro" },
      ],
    });
    expect(telegram.outbox).toEqual([]);
  });
});

describe("answerOptIn", () => {
  test("an accept connects both people, flips the CRM row, and tells the wearer", async () => {
    await sent();
    expect(await telegram.answer("i_1", true)).toEqual({
      reply: "Connected. I sent you both an intro.",
    });

    expect(telegram.outbox.slice(1)).toEqual([
      { kind: "message", toHandle: "alexchen", text: INTRO_TEXT, messageId: 2 },
      { kind: "message", toHandle: "elena_tonx", text: INTRO_TEXT, messageId: 3 },
    ]);
    expect(crm.rows.map((row) => row.status)).toEqual(["CONNECTED"]);
    expect(intros.get("i_1")?.status).toBe("CONNECTED");
    expect(notified).toEqual([[UID, { type: "intro_update", intro: summary("CONNECTED") }]]);
    expect(refreshed).toEqual([UID]);
  });

  test("an accept when person A has not started the bot hands over A's handle", async () => {
    const onlyAlex = createFakeTelegram({ reachable: ["alexchen"] });
    await sent({ telegram: onlyAlex });

    expect(await onlyAlex.answer("i_1", true)).toEqual({
      reply: "Connected. Here is Elena: @elena_tonx",
    });
    expect(onlyAlex.outbox.slice(1)).toEqual([
      { kind: "message", toHandle: "alexchen", text: INTRO_TEXT, messageId: 2 },
    ]);
    expect(intros.get("i_1")?.status).toBe("CONNECTED");
  });

  test("an accept when person A has no handle names A without one", async () => {
    const { telegramHandle: _handle, ...elenaWithoutHandle } = ELENA;
    await sent({ personA: elenaWithoutHandle });
    expect(await telegram.answer("i_1", true)).toEqual({ reply: "Connected. Here is Elena." });
    expect(telegram.outbox.slice(1).map((entry) => entry.toHandle)).toEqual(["alexchen"]);
  });

  test("a redelivered accept replies the same and sends nothing new", async () => {
    await sent();
    const first = await telegram.answer("i_1", true);
    const outboxBefore = [...telegram.outbox];
    const notifiedBefore = [...notified];
    const setStatus = vi.spyOn(crm, "setIntroStatus");

    expect(await telegram.answer("i_1", true)).toEqual(first);
    expect(telegram.outbox).toEqual(outboxBefore);
    expect(notified).toEqual(notifiedBefore);
    expect(refreshed).toEqual([UID]);
    expect(setStatus).not.toHaveBeenCalled();
  });

  test("a decline flips the CRM row and tells the wearer without messaging person A", async () => {
    await sent();
    expect(await telegram.answer("i_1", false)).toEqual({
      reply: "No problem. I will let them know.",
    });
    expect(telegram.outbox).toHaveLength(1);
    expect(crm.rows.map((row) => row.status)).toEqual(["DECLINED"]);
    expect(notified).toEqual([[UID, { type: "intro_update", intro: summary("DECLINED") }]]);
    expect(refreshed).toEqual([UID]);
  });

  test("a redelivered decline replies the same and does nothing", async () => {
    await sent();
    await telegram.answer("i_1", false);
    expect(await telegram.answer("i_1", false)).toEqual({
      reply: "No problem. I will let them know.",
    });
    expect(notified).toHaveLength(1);
    expect(refreshed).toEqual([UID]);
  });

  test("a decline after an accept is already answered and has no side effects", async () => {
    await sent();
    await telegram.answer("i_1", true);
    const outboxBefore = [...telegram.outbox];

    expect(await telegram.answer("i_1", false)).toEqual({
      reply: "This intro was already answered.",
    });
    expect(telegram.outbox).toEqual(outboxBefore);
    expect(crm.rows.map((row) => row.status)).toEqual(["CONNECTED"]);
    expect(intros.get("i_1")?.status).toBe("CONNECTED");
    expect(notified).toHaveLength(1);
  });

  test("an unknown intro no longer exists", async () => {
    workflow();
    expect(await telegram.answer("i_missing", true)).toEqual({
      reply: "This intro no longer exists.",
    });
  });

  test("a CRM update that throws is logged and the wearer is still notified", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const flaky: CrmPort = {
      logIntro: crm.logIntro,
      setIntroStatus: () => Promise.reject(new Error("notion down")),
    };
    await sent({ crm: flaky });

    expect(await telegram.answer("i_1", true)).toEqual({
      reply: "Connected. I sent you both an intro.",
    });
    expect(intros.get("i_1")?.status).toBe("CONNECTED");
    expect(notified).toEqual([[UID, { type: "intro_update", intro: summary("CONNECTED") }]]);
    expect(refreshed).toEqual([UID]);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe("openInvite", () => {
  let unreachable: FakeTelegram;

  beforeEach(() => {
    unreachable = createFakeTelegram({ reachable: [] });
  });

  async function invited(port: FakeTelegram = unreachable): Promise<void> {
    await workflow({ telegram: port }).execute(UID, "p_1", BOTH);
    notified = [];
    refreshed = [];
  }

  test("person B opening the link gets the opt-in card and the wearer sees it pending", async () => {
    await invited();
    expect(await unreachable.openInvite("i_1", "@AlexChen")).toEqual({ reply: null });

    expect(unreachable.outbox).toEqual([
      { kind: "opt_in", toHandle: "alexchen", text: OPT_IN_TEXT, introId: "i_1", messageId: 1 },
    ]);
    expect(intros.get("i_1")).toMatchObject({ status: "PENDING_OPT_IN", telegramMessageId: 1 });
    expect(crm.rows.map((row) => row.status)).toEqual(["PENDING_OPT_IN"]);
    expect(notified).toEqual([[UID, { type: "intro_update", intro: summary("PENDING_OPT_IN") }]]);
    expect(refreshed).toEqual([UID]);
  });

  test("an unknown intro is no longer valid", async () => {
    await invited();
    expect(await unreachable.openInvite("i_missing", "alexchen")).toEqual({
      reply: "This invite is no longer valid.",
    });
  });

  test.each([
    ["another handle", "elena_tonx"],
    ["no handle", undefined],
  ])("a sender with %s is told the invite is for someone else", async (_label, handle) => {
    await invited();
    expect(await unreachable.openInvite("i_1", handle)).toEqual({
      reply: "This invite is for someone else.",
    });
    expect(unreachable.outbox).toEqual([]);
    expect(intros.get("i_1")?.status).toBe("DRAFT");
    expect(notified).toEqual([]);
  });

  test("an intro that already went out has already been seen", async () => {
    await sent();
    expect(await telegram.openInvite("i_1", "alexchen")).toEqual({
      reply: "You have already seen this intro.",
    });
    expect(telegram.outbox).toHaveLength(1);
    expect(notified).toEqual([]);
  });

  test("a card that fails to send asks for another try and leaves the intro DRAFT", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken: FakeTelegram = {
      ...unreachable,
      sendOptIn: () => Promise.reject(new Error("telegram down")),
    };
    await invited(broken);

    expect(await broken.openInvite("i_1", "alexchen")).toEqual({
      reply: "Something went wrong. Try the link again.",
    });
    expect(intros.get("i_1")?.status).toBe("DRAFT");
    expect(crm.rows.map((row) => row.status)).toEqual(["DRAFT"]);
    expect(notified).toEqual([]);
    expect(refreshed).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "[relay] invite opt-in for intro i_1: Failed: telegram down",
    );
  });
});
