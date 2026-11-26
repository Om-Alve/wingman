import {
  type ActionPlan,
  type ContactDossier,
  FIXTURE_CONTACTS,
  type ServerMessage,
} from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import type { BriefIntent } from "../briefs/service";
import { type Database, openDatabase } from "../db/database";
import { createFakeCalendar, type FakeCalendar } from "../ports/calendar";
import { createRuleBasedLlm, type LlmPort, type RouteIntentInput } from "../ports/llm";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { fakeDeps, recordingSession } from "../testing";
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

let db: Database;
let contacts: ContactStore;
let plans: PlanStore;
let calendar: FakeCalendar;

const NOW = "2026-11-25T10:00:00.000Z";
const DECK_URL = "https://example.com/deck";

function service(llm: LlmPort = createRuleBasedLlm()): IntentService {
  return createIntentService({
    llm,
    contacts,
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
  const deps = fakeDeps(NOW);
  contacts = createContactStore(db, deps);
  plans = createPlanStore(db, deps);
  calendar = createFakeCalendar({ now: deps.now, demoMeeting: true });
  for (const contact of [...FIXTURE_CONTACTS, MAYA]) contacts.upsert(UID, contact);
});

type Routed = { reply: ServerMessage | null; started: BriefIntent[] };

const brief = (person: string, company: string, goal: string): Routed => ({
  reply: null,
  started: [{ kind: "BRIEF", person, company, goal }],
});

describe("intent service handleUtterance", () => {
  test.each<[string, string, Routed]>([
    ["a person with a company and no goal", "Elena from TonX", brief("Elena", "TonX", "")],
    ["a bare name", "Tim Cook", brief("Tim Cook", "", "")],
    ["who is a person", "who is Elena?", brief("Elena", "", "")],
    ["a known handle", "@elena_tonx", brief("Elena Volkova", "TonX", "")],
    ["a known handle in another case", " @AlexChen ", brief("Alex Chen", "Sequoia", "")],
    ["an unknown handle", "@zed_nobody", brief("@zed_nobody", "", "")],
    [
      "a goal sentence",
      "Tim Cook from Apple, I want an internship",
      brief("Tim Cook", "Apple", "an internship"),
    ],
    [
      "a follow-up for an unknown person",
      "Follow up with Zed, send the deck",
      {
        reply: { type: "error", code: "not_found", message: 'No match for "Zed"' },
        started: [],
      },
    ],
    [
      "junk",
      "the quick brown fox jumps",
      { reply: { type: "error", code: "bad_message", message: "Did not catch that" }, started: [] },
    ],
    [
      "silence",
      "   ",
      { reply: { type: "error", code: "bad_message", message: "Did not catch that" }, started: [] },
    ],
  ])("%s", async (_label, transcript, expected) => {
    const session = recordingSession();
    const reply = await service().handleUtterance(UID, transcript, session);
    expect({ reply, started: session.started }).toEqual(expected);
    expect(plans.get(UID, "p_1")).toBeNull();
  });

  test("a handle names its contact without asking the model", async () => {
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      routeIntent: () => Promise.reject(new Error("the model was called")),
    };
    const session = recordingSession();
    expect(await service(llm).handleUtterance(UID, "@alexchen", session)).toBeNull();
    expect(session.started).toEqual([
      { kind: "BRIEF", person: "Alex Chen", company: "Sequoia", goal: "" },
    ]);
  });

  test("another wearer's contact does not resolve a handle", async () => {
    const session = recordingSession();
    await service().handleUtterance(OTHER, "@elena_tonx", session);
    expect(session.started).toEqual([
      { kind: "BRIEF", person: "@elena_tonx", company: "", goal: "" },
    ]);
  });

  test("routes the transcript with the wearer's contacts as known people", async () => {
    contacts.upsert(OTHER, { ...MAYA, id: "zoe-other", name: "Zoe Other", company: "Elsewhere" });
    const inputs: RouteIntentInput[] = [];
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      routeIntent: async (input) => {
        inputs.push(input);
        return { kind: "BRIEF", person: "Maya Patel", company: "Even Realities", goal: "" };
      },
    };
    const session = recordingSession();
    expect(await service(llm).handleUtterance(UID, "who is Myra?", session)).toBeNull();
    expect(session.started).toEqual([
      { kind: "BRIEF", person: "Maya Patel", company: "Even Realities", goal: "" },
    ]);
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
      contactId: "elena-volkova",
      executedAt: null,
    });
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
      await service().handleUtterance(UID, "Tell Alex thanks for the advice", recordingSession()),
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
              text: "Great meeting you, Alex. Thanks for the advice.",
            },
          },
          {
            id: "notion_save",
            enabled: true,
            action: {
              kind: "NOTION_SAVE_CONTACT",
              name: "Alex Chen",
              note: "thanks for the advice",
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
  let plan: ActionPlan | null;

  beforeEach(async () => {
    intents = service();
    const reply = await intents.handleUtterance(UID, SPEC_UTTERANCE, recordingSession());
    plan = reply?.type === "plan" ? reply.plan : null;
  });

  test("removes the plan", () => {
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")).toBeNull();
  });

  test("discarding twice is harmless", () => {
    intents.discard(UID, "p_1");
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")).toBeNull();
  });

  test("another uid can neither get nor discard the plan", () => {
    expect(plans.get(OTHER, "p_1")).toBeNull();
    intents.discard(OTHER, "p_1");
    expect(plans.get(UID, "p_1")?.plan).toEqual(plan);
    expect(plan?.title).toBe("Follow up with Elena");
  });

  test("an executed plan stays", () => {
    db.prepare("UPDATE plans SET executed_at = ? WHERE id = ?").run(
      "2026-11-25T10:05:00.000Z",
      "p_1",
    );
    intents.discard(UID, "p_1");
    expect(plans.get(UID, "p_1")?.executedAt).toBe("2026-11-25T10:05:00.000Z");
  });
});
