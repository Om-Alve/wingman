import type { ActionPlan, ContactDossier, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { createFakeCalendar, type FakeCalendar } from "../ports/calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "../ports/crm";
import { createFakeTelegram, type FakeTelegram, type TelegramPort } from "../ports/telegram";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { createIntroStore, type IntroStore } from "../stores/intros";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { ELENA, fakeDeps } from "../testing";
import { createPlanExecution, type PlanExecution } from "./execution";

const UID = "u_wearer";
// 01:30 on Thursday Nov 26 in Dubai, still Wednesday Nov 25 in UTC.
const AT = "2026-11-25T21:30:00.000Z";
const MESSAGE =
  "Great meeting you, Elena. Here is our deck: https://example.com/deck " +
  "Are you free for coffee Thursday at 11?";
const NOTE = "send her our deck; suggest coffee Thursday at 11";
const SLOT = { startIso: "2026-11-26T11:00:00+04:00", endIso: "2026-11-26T11:30:00+04:00" };
const ALL = ["tg_message", "notion_save", "gcal_hold"];

const PLAN: ActionPlan = {
  id: "p_1",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "tg_message",
      enabled: true,
      action: { kind: "TG_MESSAGE", to: "elena_tonx", text: MESSAGE },
    },
    {
      id: "notion_save",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONTACT", name: "Elena Volkova", note: NOTE },
    },
    {
      id: "gcal_hold",
      enabled: true,
      action: { kind: "GCAL_HOLD", title: "Coffee with Elena", ...SLOT, free: true },
    },
  ],
};

const ELENA_AFTER_MESSAGE: ContactDossier = {
  ...ELENA,
  lastTouchpoint: 'TG Nov 26: "Great meeting you, Elena. Here is our de..."',
  touchpoints: [
    'TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
    'TG Oct 18: "Loved the G2 demo video"',
    'Notion Sep 30: "Met at TOKEN2049 Singapore"',
  ],
};

let contacts: ContactStore;
let intros: IntroStore;
let plans: PlanStore;
let telegram: FakeTelegram;
let crm: FakeCrm;
let calendar: FakeCalendar;
let notified: [string, ServerMessage][];
let refreshed: string[];

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps(AT);
  contacts = createContactStore(db, deps);
  intros = createIntroStore(db, deps);
  plans = createPlanStore(db, deps);
  telegram = createFakeTelegram({ reachable: ["elena_tonx"] });
  crm = createFakeCrm();
  calendar = createFakeCalendar({ now: deps.now });
  notified = [];
  refreshed = [];
  contacts.upsert(UID, ELENA);
  plans.save({ uid: UID, introId: null, contactId: ELENA.id, plan: PLAN });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function execution(
  overrides: { telegram?: TelegramPort; crm?: CrmPort; refreshRadar?: () => Promise<void> } = {},
): PlanExecution {
  return createPlanExecution({
    plans,
    intros,
    contacts,
    telegram: overrides.telegram ?? telegram,
    crm: overrides.crm ?? crm,
    calendar,
    now: () => new Date(AT),
    timeZone: "Asia/Dubai",
    notify: (uid, message) => {
      notified.push([uid, message]);
    },
    refreshRadar:
      overrides.refreshRadar ??
      (async (uid) => {
        refreshed.push(uid);
      }),
  });
}

function elena(): ContactDossier | null {
  return contacts.getById(UID, ELENA.id);
}

describe("execute a follow-up", () => {
  test("sends the message, saves the person, holds the slot, updates the dossier, and refreshes once", async () => {
    expect(await execution().execute(UID, "p_1", ALL)).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        { itemId: "tg_message", ok: true },
        { itemId: "notion_save", ok: true },
        { itemId: "gcal_hold", ok: true },
      ],
    });
    expect(telegram.outbox).toEqual([
      { kind: "message", toHandle: "elena_tonx", text: MESSAGE, messageId: 1 },
    ]);
    expect(crm.people).toEqual([
      {
        pageId: "person_1",
        name: "Elena Volkova",
        company: "TonX",
        telegramHandle: "elena_tonx",
        notes: [NOTE],
      },
    ]);
    expect(calendar.events).toEqual([
      { eventId: "event_1", uid: UID, title: "Coffee with Elena", ...SLOT },
    ]);
    expect(elena()).toEqual({ ...ELENA_AFTER_MESSAGE, notionPageId: "person_1", note: NOTE });
    expect(refreshed).toEqual([UID]);
    expect(notified).toEqual([]);
  });

  test("runs only the selected items", async () => {
    expect(await execution().execute(UID, "p_1", ["gcal_hold"])).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "gcal_hold", ok: true }],
    });
    expect(telegram.outbox).toEqual([]);
    expect(crm.people).toEqual([]);
    expect(elena()).toEqual(ELENA);
    expect(refreshed).toEqual([UID]);
  });

  test("a repeat says Already sent and records nothing new", async () => {
    const flow = execution();
    await flow.execute(UID, "p_1", ALL);
    expect(await flow.execute(UID, "p_1", ALL)).toEqual({
      type: "error",
      code: "bad_message",
      message: "Already sent",
    });
    expect([telegram.outbox.length, crm.people.length, calendar.events.length]).toEqual([1, 1, 1]);
    expect(refreshed).toEqual([UID]);
  });
});

describe("TG_MESSAGE", () => {
  test("a short message is quoted whole and telegram is added to the sources once", async () => {
    const plan: ActionPlan = {
      ...PLAN,
      id: "p_2",
      items: [
        {
          id: "tg_message",
          enabled: true,
          action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Thanks, Elena." },
        },
      ],
    };
    contacts.upsert(UID, { ...ELENA, sources: ["notion"] });
    plans.save({ uid: UID, introId: null, contactId: ELENA.id, plan });
    await execution().execute(UID, "p_2", ["tg_message"]);
    expect(elena()).toEqual({
      ...ELENA_AFTER_MESSAGE,
      lastTouchpoint: 'TG Nov 26: "Thanks, Elena."',
      sources: ["notion", "telegram"],
    });
  });

  test("an unreachable handle sends nothing and leaves the dossier alone", async () => {
    const unreachable = createFakeTelegram({ reachable: [] });
    expect(await execution({ telegram: unreachable }).execute(UID, "p_1", ["tg_message"])).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "tg_message", ok: false, detail: "@elena_tonx has not started the bot" }],
    });
    expect(unreachable.outbox).toEqual([]);
    expect(elena()).toEqual(ELENA);
  });
});

describe("NOTION_SAVE_CONTACT", () => {
  test("an existing page id is reused and the sources keep their order", async () => {
    contacts.upsert(UID, { ...ELENA, notionPageId: "notion_elena", note: "Prefers Telegram" });
    await execution().execute(UID, "p_1", ["notion_save"]);
    expect(crm.people).toEqual([
      {
        pageId: "notion_elena",
        name: "Elena Volkova",
        company: "TonX",
        telegramHandle: "elena_tonx",
        notes: [NOTE],
      },
    ]);
    expect(elena()).toEqual({ ...ELENA, notionPageId: "notion_elena", note: NOTE });
  });

  test("a CRM failure fails the item and leaves the dossier alone", async () => {
    const down: CrmPort = { ...crm, savePerson: () => Promise.reject(new Error("notion down")) };
    expect(await execution({ crm: down }).execute(UID, "p_1", ["notion_save"])).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "notion_save", ok: false, detail: "Failed: notion down" }],
    });
    expect(elena()).toEqual(ELENA);
  });
});

describe("GCAL_HOLD", () => {
  test("invites the person's email when the dossier has one", async () => {
    contacts.upsert(UID, { ...ELENA, email: "elena@tonx.org" });
    await execution().execute(UID, "p_1", ["gcal_hold"]);
    expect(calendar.events).toEqual([
      {
        eventId: "event_1",
        uid: UID,
        title: "Coffee with Elena",
        ...SLOT,
        attendeeEmail: "elena@tonx.org",
      },
    ]);
  });

  test("a slot taken since planning is refused and nothing is held", async () => {
    await calendar.hold(UID, {
      title: "Board call",
      startIso: "2026-11-26T07:15:00.000Z",
      endIso: "2026-11-26T08:15:00.000Z",
    });
    expect(await execution().execute(UID, "p_1", ["gcal_hold"])).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "gcal_hold", ok: false, detail: "Slot is no longer free" }],
    });
    expect(calendar.events.map((event) => event.title)).toEqual(["Board call"]);
  });
});

describe("execute failures", () => {
  test("an executor that throws fails its item and the others still run", async () => {
    const broken: TelegramPort = {
      ...telegram,
      sendMessage: () => Promise.reject(new Error("telegram down")),
    };
    expect(await execution({ telegram: broken }).execute(UID, "p_1", ALL)).toEqual({
      type: "executed",
      planId: "p_1",
      results: [
        { itemId: "tg_message", ok: false, detail: "Failed: telegram down" },
        { itemId: "notion_save", ok: true },
        { itemId: "gcal_hold", ok: true },
      ],
    });
    expect(elena()).toEqual({ ...ELENA, notionPageId: "person_1", note: NOTE });
    expect(calendar.events).toHaveLength(1);
    expect(refreshed).toEqual([UID]);
  });

  test("a plan whose contact is gone fails each follow-up item", async () => {
    plans.save({ uid: UID, introId: null, contactId: "zed", plan: { ...PLAN, id: "p_3" } });
    expect(await execution().execute(UID, "p_3", ALL)).toEqual({
      type: "executed",
      planId: "p_3",
      results: [
        { itemId: "tg_message", ok: false, detail: "Failed: This plan has no contact" },
        { itemId: "notion_save", ok: false, detail: "Failed: This plan has no contact" },
        { itemId: "gcal_hold", ok: false, detail: "Failed: This plan has no contact" },
      ],
    });
    expect([telegram.outbox.length, crm.people.length, calendar.events.length]).toEqual([0, 0, 0]);
  });

  test("a radar refresh that throws is logged and the results still come back", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refresh = vi.fn(() => Promise.reject(new Error("socket gone")));
    const result = await execution({ refreshRadar: refresh }).execute(UID, "p_1", ["gcal_hold"]);
    expect(result).toEqual({
      type: "executed",
      planId: "p_1",
      results: [{ itemId: "gcal_hold", ok: true }],
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe("coach actions", () => {
  test("a DEBRIEF plan reports each coach action as not available yet and writes nothing", async () => {
    const debrief: ActionPlan = {
      id: "p_debrief",
      kind: "DEBRIEF",
      title: "Debrief with Elena",
      items: [
        {
          id: "conversation",
          enabled: true,
          action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova, Demo Day slot" },
        },
        {
          id: "person",
          enabled: true,
          action: { kind: "NOTION_UPDATE_PERSON", name: "Elena Volkova" },
        },
        {
          id: "lessons",
          enabled: true,
          action: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
        },
        {
          id: "recap",
          enabled: true,
          action: { kind: "TG_SELF_MESSAGE", text: "Recap: progress with Elena" },
        },
        {
          id: "draft",
          enabled: true,
          action: { kind: "GMAIL_DRAFT", to: "", subject: "Traction", body: "Hi Elena," },
        },
      ],
    };
    plans.save({ uid: UID, introId: null, plan: debrief });
    const ids = ["conversation", "person", "lessons", "recap", "draft"];
    expect(await execution().execute(UID, "p_debrief", ids)).toEqual({
      type: "executed",
      planId: "p_debrief",
      results: [
        { itemId: "conversation", ok: false, detail: "Not available yet" },
        { itemId: "person", ok: false, detail: "Not available yet" },
        { itemId: "lessons", ok: false, detail: "Not available yet" },
        { itemId: "recap", ok: false, detail: "Not available yet" },
        { itemId: "draft", ok: false, detail: "Not available yet" },
      ],
    });
    expect([telegram.outbox.length, crm.people.length, calendar.events.length]).toEqual([0, 0, 0]);
    expect(refreshed).toEqual([UID]);
  });
});
