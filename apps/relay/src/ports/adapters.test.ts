import { afterEach, describe, expect, test, vi } from "vitest";
import { fakeDeps } from "../testing";
import { type AdapterConfig, createAdapters } from "./adapters";

const OFFLINE: AdapterConfig = {
  deepgram: null,
  anthropic: null,
  openAiCompat: null,
  exa: null,
  notion: null,
  x: null,
  demoMeeting: false,
  briefWriter: { provider: "claude" },
};

function socialFor(config: AdapterConfig) {
  return createAdapters(config, fakeDeps("2026-11-26T09:00:00.000Z").now).ports.social;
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
  return createAdapters(config, fakeDeps("2026-11-26T09:00:00.000Z").now);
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

  test("LLM_BRIEF_PROVIDER=groq moves briefs to the Groq model at its effort", () => {
    const groq = adaptersFor({
      ...OFFLINE,
      groq: {
        baseUrl: "https://api.groq.example/openai/v1",
        apiKey: "groq-test-key",
        model: "qwen/qwen3.8-27b",
        reasoningEffort: "none",
      },
      briefWriter: { provider: "groq" },
    });
    expect(groq.briefModel).toBe("qwen/qwen3.8-27b (reasoning none)");
  });
});

describe("createAdapters cue", () => {
  const COMPAT = {
    baseUrl: "https://res.example/openai/v1",
    apiKey: "compat-test-key",
    cueModel: "luna-hermes",
    reasoningEffort: "none",
  };
  const GROQ = {
    baseUrl: "https://api.groq.example/openai/v1",
    apiKey: "groq-test-key",
    model: "qwen/qwen3.8-27b",
    reasoningEffort: "none",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("without LLM_CUE_PROVIDER cues keep the old order, and a Groq key alone changes nothing", () => {
    const cueOf = (config: AdapterConfig) => {
      const adapters = adaptersFor(config);
      return [adapters.cueModel, adapters.modes.cue];
    };
    expect(cueOf(OFFLINE)).toEqual(["rules", "fake"]);
    expect(cueOf({ ...OFFLINE, groq: GROQ })).toEqual(["rules", "fake"]);
    expect(cueOf({ ...OFFLINE, openAiCompat: COMPAT, groq: GROQ })).toEqual([
      "luna-hermes",
      "live",
    ]);
    expect(cueOf({ ...OFFLINE, openAiCompat: COMPAT, groq: GROQ, cueProvider: "claude" })).toEqual([
      "rules",
      "fake",
    ]);
  });

  test("LLM_CUE_PROVIDER=groq asks Groq with a bearer token over a kept-alive connection", async () => {
    const urls: string[] = [];
    const headers: unknown[] = [];
    const fetchModule = await import("./fetch");
    vi.spyOn(fetchModule, "createKeptAliveFetch").mockReturnValue(
      async (url: string, init: RequestInit) => {
        urls.push(url);
        headers.push(init.headers);
        const chunk = { choices: [{ delta: { content: "WHO: THEM\nNONE" } }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
      },
    );
    const adapters = adaptersFor({
      ...OFFLINE,
      openAiCompat: COMPAT,
      groq: GROQ,
      cueProvider: "groq",
    });
    expect([adapters.cueModel, adapters.modes.cue]).toEqual(["qwen/qwen3.8-27b", "live"]);
    const answer = await adapters.ports.llm.cue({
      goal: "an internship",
      wearer: null,
      brief: null,
      turns: [{ speaker: "unknown", text: "So what do you work on?", voice: 1 }],
      cues: [],
      avoid: [],
      voiceSays: null,
    });
    expect(answer).toEqual({ who: "them", cue: null });
    expect(urls).toEqual(["https://api.groq.example/openai/v1/chat/completions"]);
    expect(headers).toEqual([
      { "Content-Type": "application/json", Authorization: "Bearer groq-test-key" },
    ]);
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

describe("createAdapters speech recognition", () => {
  const DEEPGRAM = { apiKey: "dg-test-key", model: "nova-3" };
  const SONIOX = { apiKey: "soniox-test-key", model: "stt-rt-v6" };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function spyOnRecognisers() {
    const deepgram = await import("./stt-deepgram");
    const flux = await import("./stt-deepgram-flux");
    const soniox = await import("./stt-soniox");
    const port = (name: string) => ({
      open: vi.fn().mockName(`${name}.open`),
      openLive: vi.fn().mockName(`${name}.openLive`),
    });
    return {
      deepgram: vi
        .spyOn(deepgram, "createDeepgramStt")
        .mockImplementation(({ model }) => port(model)),
      flux: vi
        .spyOn(flux, "createDeepgramFluxStt")
        .mockImplementation(({ model }, command) => ({ ...port(model), open: command.open })),
      soniox: vi.spyOn(soniox, "createSonioxStt").mockImplementation(({ model }) => port(model)),
    };
  }

  const names = (stt: { open: unknown; openLive: unknown }) =>
    [stt.open, stt.openLive].map((fn) => (fn as { getMockName(): string }).getMockName());

  test("without a key the recogniser is scripted, and a Deepgram key alone streams nova-3", async () => {
    await spyOnRecognisers();
    const offline = adaptersFor(OFFLINE);
    expect([offline.modes.stt, offline.fakes.stt]).toEqual(["fake", offline.ports.stt]);
    const live = adaptersFor({ ...OFFLINE, deepgram: DEEPGRAM, soniox: SONIOX });
    expect([live.modes.stt, live.fakes.stt]).toEqual(["live", null]);
    expect(names(live.ports.stt)).toEqual(["nova-3.open", "nova-3.openLive"]);
  });

  test("a Flux live model streams conversations on Flux and keeps nova-3 for commands", async () => {
    const spies = await spyOnRecognisers();
    const { ports } = adaptersFor({
      ...OFFLINE,
      deepgram: { ...DEEPGRAM, liveModel: "flux-general-en" },
    });
    expect(names(ports.stt)).toEqual(["nova-3.open", "flux-general-en.openLive"]);
    expect(spies.flux.mock.calls[0]?.[0]).toEqual({
      apiKey: "dg-test-key",
      model: "flux-general-en",
    });
  });

  test("any other live model streams conversations on that Deepgram model", async () => {
    await spyOnRecognisers();
    const { ports } = adaptersFor({
      ...OFFLINE,
      deepgram: { ...DEEPGRAM, liveModel: "nova-3-medical" },
    });
    expect(names(ports.stt)).toEqual(["nova-3.open", "nova-3-medical.openLive"]);
  });

  test("STT_PROVIDER=soniox moves commands and conversations to Soniox", async () => {
    const spies = await spyOnRecognisers();
    const { ports, modes } = adaptersFor({
      ...OFFLINE,
      deepgram: DEEPGRAM,
      soniox: SONIOX,
      sttProvider: "soniox",
    });
    expect([modes.stt, ...names(ports.stt)]).toEqual([
      "live",
      "stt-rt-v6.open",
      "stt-rt-v6.openLive",
    ]);
    expect(spies.soniox.mock.calls).toEqual([[SONIOX]]);
  });
});

describe("createAdapters voiceprint", () => {
  test("no voice is told from another without a model, and a model that is missing says how to get it", () => {
    expect(adaptersFor(OFFLINE).voiceprint).toBeNull();
    expect(() => adaptersFor({ ...OFFLINE, voiceprintModel: "/nowhere/voice.onnx" })).toThrow(
      "voiceprint model not found at /nowhere/voice.onnx; run pnpm --filter @wingman/relay voice:model",
    );
  });
});
