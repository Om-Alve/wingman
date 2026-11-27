import type { ActionPlan, ContactDossier, Debrief } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import type { PendingDebrief } from "../debrief/service";
import { createFakeCalendar, type FakeCalendar } from "../ports/calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "../ports/crm";
import { createFakeTelegram, type FakeTelegram, type TelegramPort } from "../ports/telegram";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { type ConversationStore, createConversationStore } from "../stores/conversations";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { ELENA, fakeDeps, NO_DEBRIEFS, TIM_BRIEF } from "../testing";
import { createPlanExecution, linkedinUrlOf, type PlanExecution } from "./execution";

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
let plans: PlanStore;
let telegram: FakeTelegram;
let crm: FakeCrm;
let calendar: FakeCalendar;
let refreshed: string[];

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps(AT);
  contacts = createContactStore(db, deps);
  plans = createPlanStore(db, deps);
  telegram = createFakeTelegram({ reachable: ["elena_tonx"], wearers: [UID] });
  crm = createFakeCrm();
  calendar = createFakeCalendar({ now: deps.now, demoMeeting: true });
  refreshed = [];
  contacts.upsert(UID, ELENA);
  plans.save({ uid: UID, contactId: ELENA.id, plan: PLAN });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function execution(
  overrides: { telegram?: TelegramPort; crm?: CrmPort; refreshRadar?: () => Promise<void> } = {},
): PlanExecution {
  return createPlanExecution({
    ...NO_DEBRIEFS,
    plans,
    contacts,
    telegram: overrides.telegram ?? telegram,
    crm: overrides.crm ?? crm,
    calendar,
    now: () => new Date(AT),
    timeZone: "Asia/Dubai",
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
        conversationPageIds: [],
      },
    ]);
    expect(calendar.events).toEqual([
      { eventId: "event_1", uid: UID, title: "Coffee with Elena", ...SLOT },
    ]);
    expect(elena()).toEqual({ ...ELENA_AFTER_MESSAGE, notionPageId: "person_1", note: NOTE });
    expect(refreshed).toEqual([UID]);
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
    plans.save({ uid: UID, contactId: ELENA.id, plan });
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
        conversationPageIds: [],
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
    plans.save({ uid: UID, contactId: "zed", plan: { ...PLAN, id: "p_3" } });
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

describe("debrief plans", () => {
  const DEBRIEF: Debrief = {
    conversationId: "conv-1",
    outcome: "progress",
    recap: "Tim asked for the StudyLoop link.",
    wentWell: ["You led with StudyLoop"],
    improve: ["Ask who decides"],
    commitments: [{ owner: "me", text: "Send the link" }],
    nextStep: "Send the link today",
    lessons: ["Name the decider early."],
  };
  const TURNS = [
    { speaker: "me" as const, text: "Hi Tim, I built StudyLoop." },
    { speaker: "them" as const, text: "Send me the link." },
  ];
  const PLAN: ActionPlan = {
    id: "p_debrief",
    kind: "DEBRIEF",
    title: "Debrief: Tim",
    items: [
      {
        id: "save_conversation",
        enabled: true,
        action: { kind: "NOTION_SAVE_CONVERSATION", title: "Tim Cook - an internship" },
      },
      {
        id: "update_person",
        enabled: true,
        action: { kind: "NOTION_UPDATE_PERSON", name: "Tim Cook" },
      },
      {
        id: "add_lessons",
        enabled: true,
        action: { kind: "NOTION_ADD_LESSONS", lessons: ["Name the decider early."] },
      },
      {
        id: "tg_recap",
        enabled: true,
        action: { kind: "TG_SELF_MESSAGE", text: "Debrief: Tim Cook" },
      },
      {
        id: "draft",
        enabled: true,
        action: { kind: "GMAIL_DRAFT", to: "", subject: "Thanks", body: "Hi Tim," },
      },
    ],
  };
  const ALL_ITEMS = ["save_conversation", "update_person", "add_lessons", "tg_recap", "draft"];
  const PENDING: PendingDebrief = {
    uid: UID,
    plan: PLAN,
    debrief: DEBRIEF,
    brief: {
      ...TIM_BRIEF,
      sources: [
        { title: "Tim on X", url: "https://x.com/tim_cook" },
        { title: "Tim Cook | LinkedIn", url: "https://www.linkedin.com/in/tim" },
      ],
    },
    goal: "an internship",
    turns: TURNS,
    minutes: 4,
    startedAt: new Date("2026-11-25T21:20:00.000Z"),
  };

  let pending: Map<string, PendingDebrief>;
  let dropped: string[];
  let invalidated: number;
  let conversations: ConversationStore;

  beforeEach(() => {
    pending = new Map([[PLAN.id, PENDING]]);
    dropped = [];
    invalidated = 0;
    conversations = createConversationStore(openDatabase(":memory:"));
    plans.save({ uid: UID, plan: PLAN });
  });

  function debriefExecution(overrides: { telegram?: TelegramPort; crm?: CrmPort } = {}) {
    return createPlanExecution({
      plans,
      contacts,
      telegram: overrides.telegram ?? telegram,
      crm: overrides.crm ?? crm,
      calendar,
      debriefs: {
        pending: (uid, planId) => (uid === UID ? (pending.get(planId) ?? null) : null),
        drop: (_uid, planId) => {
          dropped.push(planId);
          pending.delete(planId);
        },
      },
      profile: {
        invalidatePlaybook: () => {
          invalidated++;
        },
      },
      conversations,
      now: () => new Date(AT),
      timeZone: "Asia/Dubai",
      refreshRadar: async (uid) => {
        refreshed.push(uid);
      },
    });
  }

  test("each write lands with the pending debrief, then the relay keeps the debrief and forgets the transcript", async () => {
    expect(await debriefExecution().execute(UID, PLAN.id, ALL_ITEMS)).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        { itemId: "save_conversation", ok: true },
        { itemId: "update_person", ok: true },
        { itemId: "add_lessons", ok: true },
        { itemId: "tg_recap", ok: true },
        { itemId: "draft", ok: false, detail: "Not available yet" },
      ],
    });
    expect(crm.conversations).toEqual([
      {
        pageId: "conversation_1",
        title: "Tim Cook - an internship",
        person: "Tim Cook",
        company: "Apple",
        goal: "an internship",
        outcome: "progress",
        dateIso: "2026-11-26T01:30:00+04:00",
        minutes: 4,
        debrief: DEBRIEF,
        turns: TURNS,
      },
    ]);
    expect(crm.people).toEqual([
      {
        pageId: "person_1",
        name: "Tim Cook",
        company: "Apple",
        headline: "CEO of Apple",
        linkedinUrl: "https://www.linkedin.com/in/tim",
        lastMetIso: "2026-11-26T01:30:00+04:00",
        notes: ["Nov 26: Tim asked for the StudyLoop link."],
        conversationPageIds: ["conversation_1"],
      },
    ]);
    expect(crm.lessons).toEqual(["Nov 26 (Tim Cook): Name the decider early."]);
    expect(invalidated).toBe(1);
    expect(telegram.outbox).toEqual([
      { kind: "wearer", uid: UID, text: "Debrief: Tim Cook", messageId: 1 },
    ]);
    expect(conversations.get(UID, "conv-1")).toEqual({
      summary: {
        conversationId: "conv-1",
        personName: "Tim Cook",
        company: "Apple",
        goal: "an internship",
        outcome: "progress",
        atIso: "2026-11-25T21:20:00.000Z",
      },
      minutes: 4,
      debrief: DEBRIEF,
      notionUrl: null,
    });
    expect(dropped).toEqual([PLAN.id]);
    expect(refreshed).toEqual([UID]);
  });

  test("the saved page's url is kept with the conversation", async () => {
    const withUrl: CrmPort = {
      ...crm,
      saveConversation: async () => ({ pageId: "pg", url: "https://www.notion.so/pg" }),
    };
    await debriefExecution({ crm: withUrl }).execute(UID, PLAN.id, ["save_conversation"]);
    expect(conversations.get(UID, "conv-1")?.notionUrl).toBe("https://www.notion.so/pg");
  });

  test("a port that fails reports its error, the rest still run, and a failed lesson write keeps the playbook cache", async () => {
    const failing: CrmPort = {
      ...crm,
      saveConversation: () => Promise.reject(new Error("Notion: 500 internal_server_error")),
      upsertPerson: () => Promise.reject(new Error("Notion: 400 validation_error")),
      addLessons: () => Promise.reject(new Error("Notion: 403 restricted_resource")),
    };
    const unreachable = createFakeTelegram({ reachable: [], wearers: [] });
    const executed = await debriefExecution({ crm: failing, telegram: unreachable }).execute(
      UID,
      PLAN.id,
      ALL_ITEMS.slice(0, 4),
    );
    expect(executed).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        {
          itemId: "save_conversation",
          ok: false,
          detail: "Failed: Notion: 500 internal_server_error",
        },
        { itemId: "update_person", ok: false, detail: "Failed: Notion: 400 validation_error" },
        { itemId: "add_lessons", ok: false, detail: "Failed: Notion: 403 restricted_resource" },
        { itemId: "tg_recap", ok: false, detail: "Open the bot in Telegram first" },
      ],
    });
    expect(invalidated).toBe(0);
    expect(conversations.get(UID, "conv-1")?.notionUrl).toBeNull();
  });

  test("an expired debrief fails each write with Debrief expired and keeps no row", async () => {
    pending.clear();
    expect(await debriefExecution().execute(UID, PLAN.id, ALL_ITEMS.slice(0, 4))).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        { itemId: "save_conversation", ok: false, detail: "Debrief expired" },
        { itemId: "update_person", ok: false, detail: "Debrief expired" },
        { itemId: "add_lessons", ok: false, detail: "Debrief expired" },
        { itemId: "tg_recap", ok: false, detail: "Debrief expired" },
      ],
    });
    expect([crm.conversations.length, crm.people.length, crm.lessons.length]).toEqual([0, 0, 0]);
    expect(telegram.outbox).toEqual([]);
    expect(invalidated).toBe(0);
    expect(conversations.list(UID)).toEqual([]);
  });

  test("a plan run with nothing selected keeps no row but still forgets the debrief", async () => {
    await debriefExecution().execute(UID, PLAN.id, []);
    expect(conversations.list(UID)).toEqual([]);
    expect(dropped).toEqual([PLAN.id]);
  });

  test("a second person write appends a dated note to the same page", async () => {
    await crm.upsertPerson({
      name: "Tim Cook",
      company: "Apple",
      headline: "CEO",
      linkedinUrl: null,
      lastMetIso: "2026-11-20T10:00:00+04:00",
      note: "Met at WWDC.",
      conversationPageId: "conversation_0",
    });
    await debriefExecution().execute(UID, PLAN.id, ["update_person"]);
    expect(crm.people.map((person) => [person.pageId, person.notes])).toEqual([
      ["person_1", ["Nov 20: Met at WWDC.", "Nov 26: Tim asked for the StudyLoop link."]],
    ]);
  });

  test("a person written without its conversation links no page", async () => {
    await debriefExecution().execute(UID, PLAN.id, ["update_person"]);
    expect(crm.people.map((person) => person.conversationPageIds)).toEqual([[]]);
  });

  test("linkedinUrlOf takes the first LinkedIn profile among the sources", () => {
    expect(linkedinUrlOf(PENDING.brief)).toBe("https://www.linkedin.com/in/tim");
    expect(
      linkedinUrlOf({
        ...TIM_BRIEF,
        sources: [{ title: "Post", url: "https://www.linkedin.com/posts/tim-1" }],
      }),
    ).toBeNull();
    expect(linkedinUrlOf(null)).toBeNull();
  });
});
