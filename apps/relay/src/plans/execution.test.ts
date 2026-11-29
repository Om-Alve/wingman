import type { ActionPlan, Debrief } from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import type { PendingDebrief } from "../debrief/service";
import { debriefMessage } from "../debrief/telegram-message";
import { type CrmPort, createFakeCrm, type FakeCrm } from "../ports/crm";
import type { ProfilePort } from "../ports/research";
import type { TelegramPort } from "../ports/telegram";
import { type ConversationStore, createConversationStore } from "../stores/conversations";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { fakeDeps, TIM_BRIEF } from "../testing";
import { createPlanExecution, linkedinUrlOf } from "./execution";

const UID = "u_wearer";
// 01:30 on Thursday Nov 26 in Dubai, still Wednesday Nov 25 in UTC.
const AT = "2026-11-25T21:30:00.000Z";

let plans: PlanStore;
let crm: FakeCrm;
let refreshed: string[];

beforeEach(() => {
  plans = createPlanStore(openDatabase(":memory:"), fakeDeps(AT));
  crm = createFakeCrm();
  refreshed = [];
});

afterEach(() => {
  vi.restoreAllMocks();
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
      { id: "send_telegram", enabled: true, action: { kind: "TELEGRAM_SEND_DEBRIEF" } },
    ],
  };
  const ALL_ITEMS = ["save_conversation", "update_person", "add_lessons"];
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
  let telegramSent: string[];

  beforeEach(() => {
    telegramSent = [];
    pending = new Map([[PLAN.id, PENDING]]);
    dropped = [];
    invalidated = 0;
    conversations = createConversationStore(openDatabase(":memory:"));
    plans.save({ uid: UID, plan: PLAN });
  });

  function debriefExecution(
    overrides: {
      crm?: CrmPort | null;
      telegram?: TelegramPort | null;
      refreshRadar?: () => Promise<void>;
    } = {},
  ) {
    const pages = overrides.crm === undefined ? crm : overrides.crm;
    const chat: TelegramPort | null =
      overrides.telegram === undefined
        ? {
            send: async (text) => {
              telegramSent.push(text);
            },
          }
        : overrides.telegram;
    const profile: ProfilePort = {
      wearerProfile: async () => null,
      playbook: async () => [],
      invalidatePlaybook: () => {
        invalidated++;
      },
    };
    return createPlanExecution({
      plans,
      records: () => ({ profile, lessons: pages ?? crm, pages }),
      telegram: () => chat,
      debriefs: {
        pending: (uid, planId) => (uid === UID ? (pending.get(planId) ?? null) : null),
        drop: (_uid, planId) => {
          dropped.push(planId);
          pending.delete(planId);
        },
      },
      conversations,
      now: () => new Date(AT),
      timeZone: "Asia/Dubai",
      refreshRadar:
        overrides.refreshRadar ??
        (async (uid) => {
          refreshed.push(uid);
        }),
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
    expect(conversations.recent(UID)).toEqual([
      {
        conversationId: "conv-1",
        personName: "Tim Cook",
        company: "Apple",
        goal: "an internship",
        outcome: "progress",
        atIso: "2026-11-25T21:20:00.000Z",
      },
    ]);
    expect(dropped).toEqual([PLAN.id]);
    expect(refreshed).toEqual([UID]);
  });

  test("a port that fails reports its error, the rest still run, and a failed lesson write keeps the playbook cache", async () => {
    const failing: CrmPort = {
      ...crm,
      saveConversation: () => Promise.reject(new Error("Notion: 500 internal_server_error")),
      upsertPerson: () => Promise.reject(new Error("Notion: 400 validation_error")),
      addLessons: () => Promise.reject(new Error("Notion: 403 restricted_resource")),
    };
    const executed = await debriefExecution({ crm: failing }).execute(UID, PLAN.id, ALL_ITEMS);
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
      ],
    });
    expect(invalidated).toBe(0);
    expect(conversations.recent(UID).map((summary) => summary.conversationId)).toEqual(["conv-1"]);
  });

  test("an expired debrief fails each write with Debrief expired and keeps no row", async () => {
    pending.clear();
    expect(await debriefExecution().execute(UID, PLAN.id, ALL_ITEMS)).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        { itemId: "save_conversation", ok: false, detail: "Debrief expired" },
        { itemId: "update_person", ok: false, detail: "Debrief expired" },
        { itemId: "add_lessons", ok: false, detail: "Debrief expired" },
      ],
    });
    expect([crm.conversations.length, crm.people.length, crm.lessons.length]).toEqual([0, 0, 0]);
    expect(invalidated).toBe(0);
    expect(conversations.recent(UID)).toEqual([]);
  });

  test("without Notion the conversation is kept as the relay's summary, lessons are written, and a person is refused", async () => {
    const executed = await debriefExecution({ crm: null }).execute(UID, PLAN.id, ALL_ITEMS);
    expect(executed).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        { itemId: "save_conversation", ok: true },
        { itemId: "update_person", ok: false, detail: "Notion is not connected" },
        { itemId: "add_lessons", ok: true },
      ],
    });
    expect([crm.conversations.length, crm.people.length]).toEqual([0, 0]);
    expect(crm.lessons).toEqual(["Nov 26 (Tim Cook): Name the decider early."]);
    expect(conversations.recent(UID).map((talk) => talk.conversationId)).toEqual(["conv-1"]);
  });

  test("a selected Telegram item sends the debrief message to the wearer's chat", async () => {
    const executed = await debriefExecution().execute(UID, PLAN.id, ["send_telegram"]);
    expect(executed).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [{ itemId: "send_telegram", ok: true }],
    });
    expect(telegramSent).toEqual([debriefMessage(PENDING)]);
  });

  test("without a Telegram chat the item reports not connected", async () => {
    const executed = await debriefExecution({ telegram: null }).execute(UID, PLAN.id, [
      "send_telegram",
    ]);
    expect(executed).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [{ itemId: "send_telegram", ok: false, detail: "Telegram is not connected" }],
    });
  });

  test("a failing Telegram send fails only its item and the Notion writes still land", async () => {
    const failing: TelegramPort = {
      send: () => Promise.reject(new Error("Telegram: 403 Forbidden")),
    };
    const executed = await debriefExecution({ telegram: failing }).execute(UID, PLAN.id, [
      ...ALL_ITEMS,
      "send_telegram",
    ]);
    expect(executed).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [
        { itemId: "save_conversation", ok: true },
        { itemId: "update_person", ok: true },
        { itemId: "add_lessons", ok: true },
        { itemId: "send_telegram", ok: false, detail: "Failed: Telegram: 403 Forbidden" },
      ],
    });
    expect([crm.conversations.length, crm.people.length, crm.lessons.length]).toEqual([1, 1, 1]);
  });

  test("an unselected Telegram item sends nothing", async () => {
    await debriefExecution().execute(UID, PLAN.id, ALL_ITEMS);
    expect(telegramSent).toEqual([]);
  });

  test("a plan run with nothing selected keeps no row but still forgets the debrief", async () => {
    await debriefExecution().execute(UID, PLAN.id, []);
    expect(conversations.recent(UID)).toEqual([]);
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

  test("a radar refresh that throws is logged and the results still come back", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refresh = vi.fn(() => Promise.reject(new Error("socket gone")));
    const result = await debriefExecution({ refreshRadar: refresh }).execute(UID, PLAN.id, [
      "add_lessons",
    ]);
    expect(result).toEqual({
      type: "executed",
      planId: PLAN.id,
      results: [{ itemId: "add_lessons", ok: true }],
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  test("a repeat says Already sent and writes nothing new", async () => {
    const flow = debriefExecution();
    await flow.execute(UID, PLAN.id, ["add_lessons"]);
    expect(await flow.execute(UID, PLAN.id, ["add_lessons"])).toEqual({
      type: "error",
      code: "bad_message",
      message: "Already sent",
    });
    expect(crm.lessons).toHaveLength(1);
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
