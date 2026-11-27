import {
  type ActionPlan,
  type ContactDossier,
  FIXTURE_CONTACTS,
  type ServerMessage,
} from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import type { BriefIntent } from "../briefs/service";
import { type Database, openDatabase } from "../db/database";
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

const NOW = "2026-11-25T10:00:00.000Z";

function service(llm: LlmPort = createRuleBasedLlm()): IntentService {
  return createIntentService({
    llm,
    contacts,
    plans,
  });
}

beforeEach(() => {
  db = openDatabase(":memory:");
  const deps = fakeDeps(NOW);
  contacts = createContactStore(db, deps);
  plans = createPlanStore(db, deps);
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
    [
      "a goal sentence",
      "Tim Cook from Apple, I want an internship",
      brief("Tim Cook", "Apple", "an internship"),
    ],
    [
      "a follow-up, which the coach does not do",
      "Great chat with Elena, send her our deck",
      { reply: { type: "error", code: "bad_message", message: "Did not catch that" }, started: [] },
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

describe("intent service discard", () => {
  let intents: IntentService;
  const plan: ActionPlan = {
    id: "p_1",
    kind: "DEBRIEF",
    title: "Debrief: Elena",
    items: [
      {
        id: "save_conversation",
        enabled: true,
        action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova - a Demo Day slot" },
      },
    ],
  };

  beforeEach(() => {
    intents = service();
    plans.save({ uid: UID, plan });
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
