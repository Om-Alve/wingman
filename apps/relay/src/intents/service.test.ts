import {
  type ActionPlan,
  type ContactDossier,
  FIXTURE_CONTACTS,
  type ServerMessage,
} from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createFakeCalendar, type FakeCalendar } from "../ports/calendar";
import { createRuleBasedLlm, type LlmPort, type RouteIntentInput } from "../ports/llm";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { createIntroStore, type IntroStore } from "../stores/intros";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { ALEX, ELENA, fakeDeps, recordingSession } from "../testing";
import { createIntentService, type IntentService } from "./service";

const UID = "u_wearer";
const OTHER = "u_other";

const MAYA: ContactDossier = {
  id: "maya-patel",
  name: "Maya Patel",
  company: "Even Realities",
  lastTouchpoint: "Coffee in Dubai",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["notion"],
};

const ELENA_TO_ALEX_PLAN: ActionPlan = {
  id: "p_1",
  kind: "WARM_INTRO",
  title: "Intro Elena -> Alex",
  items: [
    {
      id: "tg_opt_in",
      enabled: true,
      action: {
        kind: "TG_OPT_IN",
        to: "alexchen",
        text: "Want an intro to Elena (TonX) re: Even G2 distribution?",
      },
    },
    {
      id: "notion_log",
      enabled: true,
      action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
    },
  ],
};

let db: Database;
let contacts: ContactStore;
let intros: IntroStore;
let plans: PlanStore;
let calendar: FakeCalendar;

const NOW = "2026-11-25T10:00:00.000Z";
const DECK_URL = "https://example.com/deck";

function service(llm: LlmPort = createRuleBasedLlm()): IntentService {
  return createIntentService({
    llm,
    contacts,
    intros,
    plans,
    calendar,
    newId: () => "p_1",
    now: () => new Date(NOW),
    timeZone: "Asia/Dubai",
    deckUrl: DECK_URL,
  });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  const deps = fakeDeps(NOW, { ids: ["i_1", "i_2"] });
  contacts = createContactStore(db, deps);
  intros = createIntroStore(db, deps);
  plans = createPlanStore(db, deps);
  calendar = createFakeCalendar({ now: deps.now });
  for (const contact of [...FIXTURE_CONTACTS, MAYA]) contacts.upsert(UID, contact);
});

describe("intent service handleUtterance", () => {
  test.each<[string, string, ServerMessage]>([
    ["LOOKUP hit", "who is Elena?", { type: "dossier", dossier: ELENA }],
    ["LOOKUP by handle", "Check @alexchen", { type: "dossier", dossier: ALEX }],
    [
      "LOOKUP miss",
      "Check Zed",
      { type: "error", code: "not_found", message: 'No match for "Zed"' },
    ],
    [
      "WARM_INTRO with an unknown person A",
      "Intro Zed to Alex",
      { type: "error", code: "not_found", message: 'No match for "Zed"' },
    ],
    [
      "WARM_INTRO with an unknown person B",
      "Intro Elena to Zed",
      { type: "error", code: "not_found", message: 'No match for "Zed"' },
    ],
    [
      "WARM_INTRO with the same contact on both sides",
      "Intro Elena to Volkova",
      { type: "error", code: "bad_message", message: "Pick two different people" },
    ],
    [
      "WARM_INTRO to someone without a Telegram handle",
      "Intro Elena to Maya",
      { type: "error", code: "bad_message", message: "Maya has no Telegram handle" },
    ],
    ["UNKNOWN", "   ", { type: "error", code: "bad_message", message: "Did not catch that" }],
  ])("%s", async (_label, transcript, expected) => {
    expect(await service().handleUtterance(UID, transcript, recordingSession())).toEqual(expected);
    expect(intros.countByRequester(UID)).toBe(0);
  });

  test("routes the transcript with the wearer's contacts as known people", async () => {
    contacts.upsert(OTHER, { ...MAYA, id: "zoe-other", name: "Zoe Other", company: "Elsewhere" });
    const inputs: RouteIntentInput[] = [];
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      routeIntent: async (input) => {
        inputs.push(input);
        return { kind: "LOOKUP", query: "Maya" };
      },
    };
    expect(await service(llm).handleUtterance(UID, "who is Myra?", recordingSession())).toEqual({
      type: "dossier",
      dossier: MAYA,
    });
    expect(inputs).toEqual([
      {
        transcript: "who is Myra?",
        knownPeople: [
          { name: "Alex Chen", company: "Sequoia" },
          { name: "Elena Volkova", company: "TonX" },
          { name: "Maya Patel", company: "Even Realities" },
        ],
      },
    ]);
  });

  test("passes at most 50 known people", async () => {
    for (let n = 10; n < 70; n++) {
      contacts.upsert(UID, { ...MAYA, id: `p-${n}`, name: `Person ${n}`, company: `Co ${n}` });
    }
    const counts: number[] = [];
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      routeIntent: async ({ transcript, knownPeople }) => {
        counts.push(knownPeople.length);
        return { kind: "UNKNOWN", transcript };
      },
    };
    await service(llm).handleUtterance(UID, "hmm", recordingSession());
    expect(counts).toEqual([50]);
  });

  test("BRIEF starts a brief on the session, replies nothing, and stores no plan", async () => {
    const session = recordingSession();
    const reply = await service().handleUtterance(
      UID,
      "Tim Cook from Apple, I want an internship",
      session,
    );
    expect(reply).toBeNull();
    expect(session.started).toEqual([
      { kind: "BRIEF", person: "Tim Cook", company: "Apple", goal: "an internship" },
    ]);
    expect(plans.get(UID, "p_1")).toBeNull();
  });

  test("WARM_INTRO returns the plan, stores it, and backs it with one DRAFT intro", async () => {
    const reply = await service().handleUtterance(
      UID,
      "Intro Elena from TonX to Alex about Even G2 distribution.",
      recordingSession(),
    );
    expect(reply).toEqual({ type: "plan", plan: ELENA_TO_ALEX_PLAN });

    expect(plans.get(UID, "p_1")).toEqual({
      plan: ELENA_TO_ALEX_PLAN,
      introId: "i_1",
      contactId: null,
      executedAt: null,
    });
    expect(intros.countByRequester(UID)).toBe(1);
    expect(intros.get("i_1")).toEqual({
      id: "i_1",
      requesterUid: UID,
      personA: ELENA,
      personB: ALEX,
      context: "Even G2 distribution",
      status: "DRAFT",
      createdAt: "2026-11-25T10:00:00.000Z",
    });
  });

  test("a failed opt-in draft leaves no DRAFT intro and no plan behind", async () => {
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      draftOptIn: () => Promise.reject(new Error("model overloaded")),
    };
    await expect(
      service(llm).handleUtterance(UID, "Intro Elena to Alex", recordingSession()),
    ).rejects.toThrow("model overloaded");
    expect(intros.countByRequester(UID)).toBe(0);
    expect(plans.get(UID, "p_1")).toBeNull();
  });
});

const ELENA_MESSAGE =
  "Great meeting you, Elena. Here is our deck: https://example.com/deck " +
  "Are you free for coffee Thursday at 11?";
const ELENA_NOTE = "send her our deck; suggest coffee Thursday at 11";
const THURSDAY_HOLD = {
  kind: "GCAL_HOLD",
  title: "Coffee with Elena",
  startIso: "2026-11-26T11:00:00+04:00",
  endIso: "2026-11-26T11:30:00+04:00",
} as const;
const SPEC_UTTERANCE = "Great chat with Elena, send her our deck and suggest coffee Thursday at 11";

describe("intent service FOLLOW_UP", () => {
  test("a person with a handle and a named time gets the message, the CRM save, and the hold", async () => {
    const reply = await service().handleUtterance(UID, SPEC_UTTERANCE, recordingSession());
    const plan: ActionPlan = {
      id: "p_1",
      kind: "FOLLOW_UP",
      title: "Follow up with Elena",
      items: [
        {
          id: "tg_message",
          enabled: true,
          action: { kind: "TG_MESSAGE", to: "elena_tonx", text: ELENA_MESSAGE },
        },
        {
          id: "notion_save",
          enabled: true,
          action: { kind: "NOTION_SAVE_CONTACT", name: "Elena Volkova", note: ELENA_NOTE },
        },
        { id: "gcal_hold", enabled: true, action: { ...THURSDAY_HOLD, free: true } },
      ],
    };
    expect(reply).toEqual({ type: "plan", plan });
    expect(plans.get(UID, "p_1")).toEqual({
      plan,
      introId: null,
      contactId: "elena-volkova",
      executedAt: null,
    });
    expect(intros.countByRequester(UID)).toBe(0);
  });

  test("a person without a Telegram handle gets no message item", async () => {
    const reply = await service().handleUtterance(
      UID,
      "Great chat with Maya, send her our deck and suggest coffee Thursday at 11",
      recordingSession(),
    );
    expect(reply).toEqual({
      type: "plan",
      plan: {
        id: "p_1",
        kind: "FOLLOW_UP",
        title: "Follow up with Maya",
        items: [
          {
            id: "notion_save",
            enabled: true,
            action: { kind: "NOTION_SAVE_CONTACT", name: "Maya Patel", note: ELENA_NOTE },
          },
          {
            id: "gcal_hold",
            enabled: true,
            action: { ...THURSDAY_HOLD, title: "Coffee with Maya", free: true },
          },
        ],
      },
    });
    expect(plans.get(UID, "p_1")?.contactId).toBe("maya-patel");
  });

  test("asks without a time get no hold item", async () => {
    expect(
      await service().handleUtterance(UID, "Tell Alex thanks for the intro", recordingSession()),
    ).toEqual({
      type: "plan",
      plan: {
        id: "p_1",
        kind: "FOLLOW_UP",
        title: "Follow up with Alex",
        items: [
          {
            id: "tg_message",
            enabled: true,
            action: {
              kind: "TG_MESSAGE",
              to: "alexchen",
              text: "Great meeting you, Alex. Thanks for the intro.",
            },
          },
          {
            id: "notion_save",
            enabled: true,
            action: {
              kind: "NOTION_SAVE_CONTACT",
              name: "Alex Chen",
              note: "thanks for the intro",
            },
          },
        ],
      },
    });
  });

  test("a busy slot is offered switched off with free false", async () => {
    await calendar.hold(UID, {
      title: "Board call",
      startIso: "2026-11-26T07:15:00.000Z",
      endIso: "2026-11-26T08:00:00.000Z",
    });
    const reply = await service().handleUtterance(UID, SPEC_UTTERANCE, recordingSession());
    expect(reply?.type === "plan" && reply.plan.items[2]).toEqual({
      id: "gcal_hold",
      enabled: false,
      action: { ...THURSDAY_HOLD, free: false },
    });
  });

  test("an unknown person is not_found and stores no plan", async () => {
    expect(
      await service().handleUtterance(UID, "Follow up with Zed, send the deck", recordingSession()),
    ).toEqual({
      type: "error",
      code: "not_found",
      message: 'No match for "Zed"',
    });
    expect(plans.get(UID, "p_1")).toBeNull();
  });
});

describe("intent service discard", () => {
  let intents: IntentService;

  beforeEach(async () => {
    intents = service();
    await intents.handleUtterance(
      UID,
      "Intro Elena to Alex about Even G2 distribution",
      recordingSession(),
    );
  });

  test("removes the plan and its DRAFT intro", () => {
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")).toBeNull();
    expect(intros.get("i_1")).toBeNull();
    expect(intros.countByRequester(UID)).toBe(0);
  });

  test("discarding twice is harmless", () => {
    intents.discard(UID, "p_1");
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")).toBeNull();
    expect(intros.countByRequester(UID)).toBe(0);
  });

  test("another uid can neither get nor discard the plan", () => {
    expect(plans.get(OTHER, "p_1")).toBeNull();
    intents.discard(OTHER, "p_1");
    expect(plans.get(UID, "p_1")?.plan).toEqual(ELENA_TO_ALEX_PLAN);
    expect(intros.get("i_1")?.status).toBe("DRAFT");
  });

  test("an unknown plan id does nothing", () => {
    intents.discard(UID, "p_missing");
    expect(plans.get(UID, "p_1")?.plan).toEqual(ELENA_TO_ALEX_PLAN);
    expect(intros.countByRequester(UID)).toBe(1);
  });

  test("an executed plan and its intro stay", () => {
    db.prepare("UPDATE plans SET executed_at = ? WHERE id = ?").run(
      "2026-11-25T10:05:00.000Z",
      "p_1",
    );
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")?.executedAt).toBe("2026-11-25T10:05:00.000Z");
    expect(intros.get("i_1")?.status).toBe("DRAFT");
  });
});
