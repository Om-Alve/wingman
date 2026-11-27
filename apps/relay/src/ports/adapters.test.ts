import { describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createTelegramChatStore } from "../stores/telegram-chats";
import { fakeDeps } from "../testing";
import { type AdapterConfig, createAdapters } from "./adapters";

const OFFLINE: AdapterConfig = {
  telegram: null,
  deepgram: null,
  anthropic: null,
  openAiCompat: null,
  exa: null,
  notion: null,
  x: null,
  publicUrl: null,
  demoMeeting: false,
  briefWriter: { provider: "claude" },
};

function socialFor(config: AdapterConfig) {
  const deps = fakeDeps("2026-11-26T09:00:00.000Z");
  const telegramChats = createTelegramChatStore(openDatabase(":memory:"), deps);
  return createAdapters(config, { telegramChats }, deps.now).ports.social;
}

describe("createAdapters social", () => {
  test("with every source fake, X answers with the fixture posts", async () => {
    const posts = await socialFor(OFFLINE).recentPosts({ name: "Tim Cook", company: "Apple" });
    expect(posts.map((post) => post.label)).toEqual(["X, Nov 21", "X, Nov 10"]);
  });

  test("with live Exa research and no X token, X answers with nothing rather than fixtures", async () => {
    const social = socialFor({ ...OFFLINE, exa: { apiKey: "exa-test-key" } });
    expect(await social.recentPosts({ name: "Tim Cook", company: "Apple" })).toEqual([]);
  });
});

function adaptersFor(config: AdapterConfig) {
  const deps = fakeDeps("2026-11-26T09:00:00.000Z");
  const telegramChats = createTelegramChatStore(openDatabase(":memory:"), deps);
  return createAdapters(config, { telegramChats }, deps.now);
}

const NOTION = {
  token: "ntn_test",
  profilePageId: "11111111-1111-1111-1111-111111111111",
  playbookPageId: "22222222-2222-2222-2222-222222222222",
  parentPageId: null,
  conversationsDbId: null,
  conversationsDataSourceId: "33333333-3333-3333-3333-333333333333",
  peopleDbId: null,
  peopleDataSourceId: "44444444-4444-4444-4444-444444444444",
  wearerName: null,
  testPrefix: null,
};

describe("createAdapters crm", () => {
  test("Notion writes are live only with the token, the playbook, and both data sources", () => {
    expect(adaptersFor(OFFLINE).modes.crm).toBe("fake");
    expect(
      adaptersFor({ ...OFFLINE, notion: { ...NOTION, peopleDataSourceId: null } }).modes.crm,
    ).toBe("fake");
    const live = adaptersFor({ ...OFFLINE, notion: NOTION });
    expect([live.modes.crm, live.fakes.crm]).toEqual(["live", null]);
  });

  test("the Notion cleanup exists only for live Notion writes with a test prefix", () => {
    expect(adaptersFor(OFFLINE).notionCleanup).toBe(null);
    expect(adaptersFor({ ...OFFLINE, notion: NOTION }).notionCleanup).toBe(null);
    const prefixed = { ...NOTION, testPrefix: "[test] " };
    expect(adaptersFor({ ...OFFLINE, notion: prefixed }).notionCleanup).toBeTypeOf("function");
    expect(
      adaptersFor({ ...OFFLINE, notion: { ...prefixed, playbookPageId: null } }).notionCleanup,
    ).toBe(null);
  });

  test("on fakes the playbook reads the lessons the CRM wrote, newest first, and the debrief adds scripted lessons", async () => {
    const { ports, fakes } = adaptersFor(OFFLINE);
    await ports.crm.addLessons({ lessons: ["First."], dateIso: "2026-11-25", about: "Ada" });
    await ports.crm.addLessons({ lessons: ["Second."], dateIso: "2026-11-26", about: "Bo" });
    expect(await ports.profile.playbook("demo")).toEqual([
      "Nov 26 (Bo): Second.",
      "Nov 25 (Ada): First.",
      "Lead with something you built, not your resume.",
      "Ask one specific question before you make the ask.",
    ]);
    fakes.debrief?.lessons.push("Scripted lesson.");
    const debrief = await ports.llm.debrief({
      goal: "",
      wearer: null,
      brief: null,
      playbook: [],
      turns: [],
      cues: [],
      minutes: 1,
    });
    expect(debrief.lessons).toEqual(["Scripted lesson."]);
  });
});

describe("createAdapters demo defaults", () => {
  test("the fake calendar invents the demo meeting only when DEMO_MEETING asks for it", async () => {
    const at = new Date("2026-11-26T09:00:00.000Z");
    expect(await adaptersFor(OFFLINE).ports.calendar.nextMeeting("demo", at)).toBeNull();
    expect(
      await adaptersFor({ ...OFFLINE, demoMeeting: true }).ports.calendar.nextMeeting("demo", at),
    ).toEqual({ startsAtIso: "2026-11-26T09:08:00.000Z", attendeeName: "Alex Chen" });
  });

  test("the fake bot reaches no wearer until reachWearer", async () => {
    const { ports, fakes } = adaptersFor(OFFLINE);
    expect(await ports.telegram.canReachWearer("demo")).toBe(false);
    fakes.telegram?.reachWearer("demo");
    expect(await ports.telegram.canReachWearer("demo")).toBe(true);
  });
});

describe("createAdapters brief writer", () => {
  const ENDPOINT = {
    baseUrl: "https://res.example/openai/v1",
    apiKey: "compat-test-key",
    cueModel: "luna-hermes",
    reasoningEffort: "none",
  };

  test("the rules write briefs on fakes, and LLM_BRIEF_PROVIDER=openai moves them to the endpoint", () => {
    expect(adaptersFor(OFFLINE).briefModel).toBe("rules");
    const openai = adaptersFor({
      ...OFFLINE,
      openAiCompat: ENDPOINT,
      briefWriter: { provider: "openai", model: "luna-hermes", reasoningEffort: "low" },
    });
    expect([openai.briefModel, openai.modes.llm]).toEqual(["luna-hermes (reasoning low)", "fake"]);
  });
});

describe("createAdapters decider", () => {
  const DECISION = {
    baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1",
    apiKey: "decision-test-key",
    model: "Decision-1.1",
  };
  const CUE_ENDPOINT = {
    baseUrl: "https://res.example.services.ai.azure.com/openai/v1",
    apiKey: "compat-test-key",
    cueModel: "luna-hermes",
    reasoningEffort: "none",
  };

  test("the decider is live only with the decision model and a live cue model", () => {
    expect(adaptersFor(OFFLINE).decider).toBeNull();
    expect(adaptersFor({ ...OFFLINE, decision: DECISION }).decider).toBeNull();
    expect(adaptersFor({ ...OFFLINE, openAiCompat: CUE_ENDPOINT }).decider).toBeNull();
    expect(
      adaptersFor({ ...OFFLINE, openAiCompat: CUE_ENDPOINT, decision: DECISION }).decider,
    ).not.toBeNull();
  });
});

describe("createAdapters grounding", () => {
  const DECISION = {
    baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1",
    apiKey: "decision-test-key",
    model: "Decision-1.1",
  };
  const ANTHROPIC = {
    apiKey: "anthropic-test-key",
    model: "claude-opus-5-5",
    briefModel: "claude-opus-5-5",
    baseUrl: null,
  };

  test("the prepared answers are checked only with the decision model and a live brief model", () => {
    expect(adaptersFor({ ...OFFLINE, anthropic: ANTHROPIC }).grounding).toBeNull();
    expect(adaptersFor({ ...OFFLINE, decision: DECISION }).grounding).toBeNull();
    expect(
      adaptersFor({ ...OFFLINE, anthropic: ANTHROPIC, decision: DECISION }).grounding,
    ).not.toBeNull();
  });
});
