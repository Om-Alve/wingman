import {
  type ActionPlan,
  type ContactDossier,
  FIXTURE_CONTACTS,
  type ServerMessage,
} from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createRuleBasedLlm, type LlmPort, type RouteIntentInput } from "../ports/llm";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { createIntroStore, type IntroStore } from "../stores/intros";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { ALEX, ELENA, fakeDeps } from "../testing";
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

function service(llm: LlmPort = createRuleBasedLlm()): IntentService {
  return createIntentService({ llm, contacts, intros, plans, newId: () => "p_1" });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T10:00:00.000Z", { ids: ["i_1", "i_2"] });
  contacts = createContactStore(db, deps);
  intros = createIntroStore(db, deps);
  plans = createPlanStore(db, deps);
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
    expect(await service().handleUtterance(UID, transcript)).toEqual(expected);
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
    expect(await service(llm).handleUtterance(UID, "who is Myra?")).toEqual({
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
    await service(llm).handleUtterance(UID, "hmm");
    expect(counts).toEqual([50]);
  });

  test("FOLLOW_UP is not available yet", async () => {
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      routeIntent: async () => ({ kind: "FOLLOW_UP", person: "Alex", asks: ["deck"] }),
    };
    expect(await service(llm).handleUtterance(UID, "Follow up with Alex")).toEqual({
      type: "error",
      code: "bad_message",
      message: "Follow-ups are not available yet",
    });
  });

  test("WARM_INTRO returns the plan, stores it, and backs it with one DRAFT intro", async () => {
    const reply = await service().handleUtterance(
      UID,
      "Intro Elena from TonX to Alex about Even G2 distribution.",
    );
    expect(reply).toEqual({ type: "plan", plan: ELENA_TO_ALEX_PLAN });

    expect(plans.get(UID, "p_1")).toEqual({
      plan: ELENA_TO_ALEX_PLAN,
      introId: "i_1",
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
    await expect(service(llm).handleUtterance(UID, "Intro Elena to Alex")).rejects.toThrow(
      "model overloaded",
    );
    expect(intros.countByRequester(UID)).toBe(0);
    expect(plans.get(UID, "p_1")).toBeNull();
  });
});

describe("intent service discard", () => {
  let intents: IntentService;

  beforeEach(async () => {
    intents = service();
    await intents.handleUtterance(UID, "Intro Elena to Alex about Even G2 distribution");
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
