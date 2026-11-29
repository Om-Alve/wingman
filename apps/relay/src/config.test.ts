import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { parseConfig, RELAY_DIR } from "./config";
import { DEFAULT_USAGE_LIMITS } from "./usage/meter";

const PROCESS_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

describe("parseConfig", () => {
  test("applies defaults on an empty env", () => {
    expect(parseConfig({})).toEqual({
      ok: true,
      config: {
        port: 8787,
        databasePath: resolve(RELAY_DIR, "data/wingman.db"),
        devRoutes: false,
        traceFile: null,
        voiceprintModel: null,
        owner: { uid: "demo", name: "Demo Wearer" },
        deepgram: null,
        soniox: null,
        sttProvider: null,
        anthropic: null,
        openAiCompat: null,
        groq: null,
        cueProvider: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        telegram: null,
        timeZone: PROCESS_ZONE,
        researchTimeoutMs: 8000,
        live: {
          resumeGraceMs: 120_000,
          maxMinutes: 30,
          cueDebounceMs: 250,
          cueMinGapMs: 4_000,
          preEndpoint: false,
          experiments: new Set(["speculate", "avoid"]),
        },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
        usage: DEFAULT_USAGE_LIMITS,
        notionOAuth: null,
        publicUrl: null,
      },
    });
  });

  test("relative paths resolve against the relay package directory", () => {
    expect(RELAY_DIR.endsWith(join("apps", "relay"))).toBe(true);
    expect(parseConfig({ DATABASE_PATH: "tmp/x.db" })).toEqual({
      ok: true,
      config: {
        port: 8787,
        databasePath: join(RELAY_DIR, "tmp", "x.db"),
        devRoutes: false,
        traceFile: null,
        voiceprintModel: null,
        owner: { uid: "demo", name: "Demo Wearer" },
        deepgram: null,
        soniox: null,
        sttProvider: null,
        anthropic: null,
        openAiCompat: null,
        groq: null,
        cueProvider: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        telegram: null,
        timeZone: PROCESS_ZONE,
        researchTimeoutMs: 8000,
        live: {
          resumeGraceMs: 120_000,
          maxMinutes: 30,
          cueDebounceMs: 250,
          cueMinGapMs: 4_000,
          preEndpoint: false,
          experiments: new Set(["speculate", "avoid"]),
        },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
        usage: DEFAULT_USAGE_LIMITS,
        notionOAuth: null,
        publicUrl: null,
      },
    });
  });

  test("accepts valid overrides", () => {
    expect(parseConfig({ PORT: "9000", DATABASE_PATH: "/var/lib/wingman/relay.db" })).toEqual({
      ok: true,
      config: {
        port: 9000,
        databasePath: "/var/lib/wingman/relay.db",
        devRoutes: false,
        traceFile: null,
        voiceprintModel: null,
        owner: { uid: "demo", name: "Demo Wearer" },
        deepgram: null,
        soniox: null,
        sttProvider: null,
        anthropic: null,
        openAiCompat: null,
        groq: null,
        cueProvider: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        telegram: null,
        timeZone: PROCESS_ZONE,
        researchTimeoutMs: 8000,
        live: {
          resumeGraceMs: 120_000,
          maxMinutes: 30,
          cueDebounceMs: 250,
          cueMinGapMs: 4_000,
          preEndpoint: false,
          experiments: new Set(["speculate", "avoid"]),
        },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
        usage: DEFAULT_USAGE_LIMITS,
        notionOAuth: null,
        publicUrl: null,
      },
    });
  });

  test("keeps the in-memory database path literal", () => {
    expect(parseConfig({ DATABASE_PATH: ":memory:" })).toEqual({
      ok: true,
      config: {
        port: 8787,
        databasePath: ":memory:",
        devRoutes: false,
        traceFile: null,
        voiceprintModel: null,
        owner: { uid: "demo", name: "Demo Wearer" },
        deepgram: null,
        soniox: null,
        sttProvider: null,
        anthropic: null,
        openAiCompat: null,
        groq: null,
        cueProvider: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        telegram: null,
        timeZone: PROCESS_ZONE,
        researchTimeoutMs: 8000,
        live: {
          resumeGraceMs: 120_000,
          maxMinutes: 30,
          cueDebounceMs: 250,
          cueMinGapMs: 4_000,
          preEndpoint: false,
          experiments: new Set(["speculate", "avoid"]),
        },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
        usage: DEFAULT_USAGE_LIMITS,
        notionOAuth: null,
        publicUrl: null,
      },
    });
  });

  test.each([
    ["1", true],
    ["true", true],
    ["0", false],
    ["false", false],
  ])("DEV_ROUTES=%s parses to %s", (flag, devRoutes) => {
    expect(parseConfig({ DEV_ROUTES: flag })).toEqual({
      ok: true,
      config: {
        port: 8787,
        databasePath: resolve(RELAY_DIR, "data/wingman.db"),
        devRoutes,
        traceFile: null,
        voiceprintModel: null,
        owner: { uid: "demo", name: "Demo Wearer" },
        deepgram: null,
        soniox: null,
        sttProvider: null,
        anthropic: null,
        openAiCompat: null,
        groq: null,
        cueProvider: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        telegram: null,
        timeZone: PROCESS_ZONE,
        researchTimeoutMs: 8000,
        live: {
          resumeGraceMs: 120_000,
          maxMinutes: 30,
          cueDebounceMs: 250,
          cueMinGapMs: 4_000,
          preEndpoint: false,
          experiments: new Set(["speculate", "avoid"]),
        },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
        usage: DEFAULT_USAGE_LIMITS,
        notionOAuth: null,
        publicUrl: null,
      },
    });
  });

  test("rejects an unknown DEV_ROUTES value", () => {
    expect(parseConfig({ DEV_ROUTES: "yes" })).toEqual({
      ok: false,
      problems: ["DEV_ROUTES must be 1, 0, true, or false"],
    });
  });

  test("rejects a non-numeric PORT", () => {
    expect(parseConfig({ PORT: "abc" })).toEqual({
      ok: false,
      problems: ["PORT must be an integer"],
    });
  });

  test("rejects a PORT above 65535", () => {
    expect(parseConfig({ PORT: "70000" })).toEqual({
      ok: false,
      problems: ["PORT must be from 1 to 65535"],
    });
  });
});

describe("parseConfig owner and pairing", () => {
  test("WEARER_NAME names the owner, who otherwise is the demo wearer", () => {
    const named = parseConfig({ WEARER_NAME: "  Om Alve " });
    const unset = parseConfig({});
    expect(named.ok && named.config.owner).toEqual({ uid: "demo", name: "Om Alve" });
    expect(unset.ok && unset.config.owner).toEqual({ uid: "demo", name: "Demo Wearer" });
  });
});

describe("parseConfig Deepgram", () => {
  test("a key alone selects Deepgram with the nova-3 model", () => {
    const parsed = parseConfig({ DEEPGRAM_API_KEY: "dg_key_123" });
    expect(parsed.ok && parsed.config.deepgram).toEqual({ apiKey: "dg_key_123", model: "nova-3" });
  });

  test("DEEPGRAM_MODEL overrides the model", () => {
    const parsed = parseConfig({
      DEEPGRAM_API_KEY: "dg_key_123",
      DEEPGRAM_MODEL: "nova-2-general",
    });
    expect(parsed.ok && parsed.config.deepgram).toEqual({
      apiKey: "dg_key_123",
      model: "nova-2-general",
    });
  });

  test("no key, or a blank key, gives no Deepgram even with a model set", () => {
    const unset = parseConfig({ DEEPGRAM_MODEL: "nova-2" });
    const blank = parseConfig({ DEEPGRAM_API_KEY: "", DEEPGRAM_MODEL: "" });
    expect(unset.ok && unset.config.deepgram).toBe(null);
    expect(blank.ok && blank.config.deepgram).toBe(null);
  });

  test("rejects a key with whitespace", () => {
    expect(parseConfig({ DEEPGRAM_API_KEY: "dg key" })).toEqual({
      ok: false,
      problems: ["DEEPGRAM_API_KEY must not contain whitespace"],
    });
  });

  test("rejects a model name that is not a Deepgram model id", () => {
    expect(parseConfig({ DEEPGRAM_API_KEY: "dg_key_123", DEEPGRAM_MODEL: "Nova 3" })).toEqual({
      ok: false,
      problems: ["DEEPGRAM_MODEL must be a Deepgram model name such as nova-3"],
    });
  });
});

describe("parseConfig speech recognisers", () => {
  test("DEEPGRAM_LIVE_MODEL streams conversations on its model and keeps nova-3 for commands", () => {
    const parsed = parseConfig({
      DEEPGRAM_API_KEY: "dg_key_123",
      DEEPGRAM_LIVE_MODEL: "flux-general-en",
    });
    expect(parsed.ok && [parsed.config.deepgram, parsed.config.sttProvider]).toEqual([
      { apiKey: "dg_key_123", model: "nova-3", liveModel: "flux-general-en" },
      null,
    ]);
  });

  test("STT_PROVIDER=deepgram-flux streams on flux-general-en unless a live model is set", () => {
    const flux = parseConfig({ DEEPGRAM_API_KEY: "dg_key_123", STT_PROVIDER: "deepgram-flux" });
    expect(flux.ok && [flux.config.deepgram, flux.config.sttProvider]).toEqual([
      { apiKey: "dg_key_123", model: "nova-3", liveModel: "flux-general-en" },
      "deepgram-flux",
    ]);
    const multi = parseConfig({
      DEEPGRAM_API_KEY: "dg_key_123",
      STT_PROVIDER: "deepgram-flux",
      DEEPGRAM_LIVE_MODEL: "flux-general-multi",
    });
    expect(multi.ok && multi.config.deepgram?.liveModel).toBe("flux-general-multi");
  });

  test("a Soniox key gives Soniox on stt-rt-v6, used only when STT_PROVIDER says soniox", () => {
    const keyed = parseConfig({ DEEPGRAM_API_KEY: "dg_key_123", SONIOX_API_KEY: "soniox_key" });
    expect(keyed.ok && [keyed.config.soniox, keyed.config.sttProvider]).toEqual([
      { apiKey: "soniox_key", model: "stt-rt-v6" },
      null,
    ]);
    const chosen = parseConfig({
      SONIOX_API_KEY: "soniox_key",
      SONIOX_MODEL: "stt-rt-v5",
      STT_PROVIDER: "soniox",
    });
    expect(chosen.ok && [chosen.config.soniox, chosen.config.sttProvider]).toEqual([
      { apiKey: "soniox_key", model: "stt-rt-v5" },
      "soniox",
    ]);
  });

  test("blank values leave the defaults", () => {
    const parsed = parseConfig({
      DEEPGRAM_API_KEY: "dg_key_123",
      DEEPGRAM_LIVE_MODEL: "",
      SONIOX_API_KEY: "",
      STT_PROVIDER: "",
    });
    expect(
      parsed.ok && [parsed.config.deepgram, parsed.config.soniox, parsed.config.sttProvider],
    ).toEqual([{ apiKey: "dg_key_123", model: "nova-3" }, null, null]);
  });

  test.each([
    [{ STT_PROVIDER: "whisper" }, "STT_PROVIDER must be deepgram, deepgram-flux, or soniox"],
    [{ STT_PROVIDER: "soniox" }, "STT_PROVIDER soniox needs SONIOX_API_KEY"],
    [{ STT_PROVIDER: "deepgram-flux" }, "STT_PROVIDER deepgram-flux needs DEEPGRAM_API_KEY"],
    [
      {
        DEEPGRAM_API_KEY: "dg_key_123",
        STT_PROVIDER: "deepgram-flux",
        DEEPGRAM_LIVE_MODEL: "nova-3",
      },
      "DEEPGRAM_LIVE_MODEL must be a Flux model such as flux-general-en when STT_PROVIDER is deepgram-flux",
    ],
    [
      { DEEPGRAM_LIVE_MODEL: "Flux 1" },
      "DEEPGRAM_LIVE_MODEL must be a Deepgram model name such as nova-3",
    ],
    [{ SONIOX_API_KEY: "soniox key" }, "SONIOX_API_KEY must not contain whitespace"],
    [
      { SONIOX_API_KEY: "soniox_key", SONIOX_MODEL: "STT v6" },
      "SONIOX_MODEL must be a Soniox model name such as stt-rt-v6",
    ],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig Exa", () => {
  test("a key selects Exa, and no key or a blank key leaves it off", () => {
    const set = parseConfig({ EXA_API_KEY: "exa-test-key" });
    const blank = parseConfig({ EXA_API_KEY: "" });
    expect(set.ok && set.config.exa).toEqual({ apiKey: "exa-test-key" });
    expect(blank.ok && blank.config.exa).toBe(null);
  });

  test("rejects a key with whitespace", () => {
    expect(parseConfig({ EXA_API_KEY: "exa key" })).toEqual({
      ok: false,
      problems: ["EXA_API_KEY must not contain whitespace"],
    });
  });
});

describe("parseConfig Telegram", () => {
  const TOKEN = "123456:ABC-test_token";

  test("a bot token alone selects Telegram with no dev wearer's chat", () => {
    const parsed = parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN });
    expect(parsed.ok && parsed.config.telegram).toEqual({ botToken: TOKEN, ownerChatId: null });
  });

  test("a chat id is the dev wearer's chat; it is trimmed", () => {
    const parsed = parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: " -1001234 " });
    expect(parsed.ok && parsed.config.telegram).toEqual({
      botToken: TOKEN,
      ownerChatId: "-1001234",
    });
    const channel = parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "@wingman" });
    expect(channel.ok && channel.config.telegram).toEqual({
      botToken: TOKEN,
      ownerChatId: "@wingman",
    });
  });

  test("neither, or blank values, leave Telegram off", () => {
    const none = parseConfig({});
    const blank = parseConfig({ TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "" });
    expect(none.ok && none.config.telegram).toBe(null);
    expect(blank.ok && blank.config.telegram).toBe(null);
  });

  test("a chat id needs a bot token", () => {
    expect(parseConfig({ TELEGRAM_CHAT_ID: "42" })).toEqual({
      ok: false,
      problems: ["TELEGRAM_BOT_TOKEN is required when TELEGRAM_CHAT_ID is set"],
    });
  });
});

describe("parseConfig Notion", () => {
  const TOKEN = "ntn_test_token";
  const PROFILE = "42466104aee580a1b9c1e4c5d6f7a8b9";

  test("a token and a profile page select Notion; ids are hyphenated and lower case", () => {
    const parsed = parseConfig({
      NOTION_TOKEN: TOKEN,
      NOTION_PROFILE_PAGE_ID: PROFILE,
      NOTION_PLAYBOOK_PAGE_ID: "52466104-AEE5-80A1-B9C1-E4C5D6F7A8B9",
      NOTION_PARENT_PAGE_ID: "62466104aee580a1b9c1e4c5d6f7a8b9",
      NOTION_CONVERSATIONS_DB_ID: "72466104aee580a1b9c1e4c5d6f7a8b9",
      NOTION_CONVERSATIONS_DATA_SOURCE_ID: "82466104aee580a1b9c1e4c5d6f7a8b9",
      NOTION_PEOPLE_DB_ID: "92466104aee580a1b9c1e4c5d6f7a8b9",
      NOTION_PEOPLE_DATA_SOURCE_ID: "a2466104aee580a1b9c1e4c5d6f7a8b9",
      WEARER_NAME: "  Om Alve ",
    });
    expect(parsed.ok && parsed.config.notion).toEqual({
      token: TOKEN,
      profilePageId: "42466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      playbookPageId: "52466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      parentPageId: "62466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      conversationsDbId: "72466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      conversationsDataSourceId: "82466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      peopleDbId: "92466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      peopleDataSourceId: "a2466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      wearerName: "Om Alve",
      testPrefix: null,
    });
  });

  test("the optional ids default to null", () => {
    const parsed = parseConfig({ NOTION_TOKEN: TOKEN, NOTION_PROFILE_PAGE_ID: PROFILE });
    expect(parsed.ok && parsed.config.notion).toEqual({
      token: TOKEN,
      profilePageId: "42466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
      playbookPageId: null,
      parentPageId: null,
      conversationsDbId: null,
      conversationsDataSourceId: null,
      peopleDbId: null,
      peopleDataSourceId: null,
      wearerName: null,
      testPrefix: null,
    });
  });

  test("no token, or blank values, leave Notion off", () => {
    const blank = parseConfig({ NOTION_TOKEN: "", NOTION_PROFILE_PAGE_ID: "" });
    const parentOnly = parseConfig({ NOTION_PARENT_PAGE_ID: PROFILE });
    expect(blank.ok && blank.config.notion).toBe(null);
    expect(parentOnly.ok && parentOnly.config.notion).toBe(null);
  });

  test("a test prefix is kept as given, trailing space included, when dev routes are on", () => {
    const parsed = parseConfig({
      NOTION_TOKEN: TOKEN,
      NOTION_PROFILE_PAGE_ID: PROFILE,
      DEV_ROUTES: "1",
      NOTION_TEST_PREFIX: "[test] ",
    });
    expect(parsed.ok && parsed.config.notion?.testPrefix).toBe("[test] ");
    const blank = parseConfig({
      NOTION_TOKEN: TOKEN,
      NOTION_PROFILE_PAGE_ID: PROFILE,
      NOTION_TEST_PREFIX: "",
    });
    expect(blank.ok && blank.config.notion?.testPrefix).toBe(null);
  });

  test("a trace file is taken relative to the relay with dev routes on, and refused without", () => {
    const parsed = parseConfig({ DEV_ROUTES: "1", TRACE_FILE: "data/trace.jsonl" });
    expect(parsed.ok && parsed.config.traceFile).toBe(resolve(RELAY_DIR, "data/trace.jsonl"));
    expect(parseConfig({ TRACE_FILE: "data/trace.jsonl" })).toEqual({
      ok: false,
      problems: ["TRACE_FILE is only allowed when DEV_ROUTES is on"],
    });
  });

  test("a voiceprint model is taken relative to the relay, and without one there is none", () => {
    const parsed = parseConfig({ VOICE_MODEL_PATH: "models/voice.onnx" });
    expect(parsed.ok && parsed.config.voiceprintModel).toBe(
      resolve(RELAY_DIR, "models/voice.onnx"),
    );
    const blank = parseConfig({ VOICE_MODEL_PATH: "" });
    expect(blank.ok && blank.config.voiceprintModel).toBe(null);
  });

  test("a test prefix without dev routes, or one that starts with a space, is a problem", () => {
    expect(
      parseConfig({
        NOTION_TOKEN: TOKEN,
        NOTION_PROFILE_PAGE_ID: PROFILE,
        NOTION_TEST_PREFIX: "[t] ",
      }),
    ).toEqual({
      ok: false,
      problems: ["NOTION_TEST_PREFIX is only allowed when DEV_ROUTES is on"],
    });
    expect(parseConfig({ DEV_ROUTES: "1", NOTION_TEST_PREFIX: " [t]" })).toEqual({
      ok: false,
      problems: ["NOTION_TEST_PREFIX must start with a visible character, such as [test] "],
    });
  });

  test("a token needs a profile page, and a profile page needs a token", () => {
    expect(parseConfig({ NOTION_TOKEN: TOKEN })).toEqual({
      ok: false,
      problems: ["NOTION_PROFILE_PAGE_ID is required when NOTION_TOKEN is set"],
    });
    expect(parseConfig({ NOTION_PROFILE_PAGE_ID: PROFILE })).toEqual({
      ok: false,
      problems: ["NOTION_TOKEN is required when NOTION_PROFILE_PAGE_ID is set"],
    });
  });

  test("rejects an id that is not 32 hex digits", () => {
    expect(
      parseConfig({ NOTION_TOKEN: TOKEN, NOTION_PROFILE_PAGE_ID: "My-profile-42466104aee5" }),
    ).toEqual({
      ok: false,
      problems: [
        "NOTION_PROFILE_PAGE_ID must be a Notion id, 32 hex digits with or without hyphens",
      ],
    });
  });
});

describe("parseConfig X", () => {
  test("a bearer token selects X, and a blank one leaves it off", () => {
    const set = parseConfig({ X_BEARER_TOKEN: "AAAAdummy%2Btoken" });
    const blank = parseConfig({ X_BEARER_TOKEN: "" });
    expect(set.ok && set.config.x).toEqual({ bearerToken: "AAAAdummy%2Btoken" });
    expect(blank.ok && blank.config.x).toBe(null);
  });

  test("rejects a token with whitespace", () => {
    expect(parseConfig({ X_BEARER_TOKEN: "AAAA dummy" })).toEqual({
      ok: false,
      problems: ["X_BEARER_TOKEN must not contain whitespace"],
    });
  });
});

describe("parseConfig Anthropic", () => {
  test("a key alone selects Claude with the claude-haiku-5-5 model", () => {
    const parsed = parseConfig({ ANTHROPIC_API_KEY: "sk-ant-test-123" });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-haiku-5-5",
      briefModel: "claude-haiku-5-5",
      baseUrl: null,
    });
  });

  test("ANTHROPIC_MODEL overrides the model and the brief model follows it", () => {
    const parsed = parseConfig({
      ANTHROPIC_API_KEY: "sk-ant-test-123",
      ANTHROPIC_MODEL: "claude-sonnet-5",
    });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-sonnet-5",
      briefModel: "claude-sonnet-5",
      baseUrl: null,
    });
  });

  test("ANTHROPIC_BRIEF_MODEL and ANTHROPIC_BASE_URL are read when set", () => {
    const parsed = parseConfig({
      ANTHROPIC_API_KEY: "sk-ant-test-123",
      ANTHROPIC_MODEL: "claude-opus-5-5",
      ANTHROPIC_BRIEF_MODEL: "claude-opus-5",
      ANTHROPIC_BASE_URL: "https://example-resource.services.ai.azure.com/anthropic",
    });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-opus-5-5",
      briefModel: "claude-opus-5",
      baseUrl: "https://example-resource.services.ai.azure.com/anthropic",
    });
  });

  test("blank brief model and base URL fall back to the defaults", () => {
    const parsed = parseConfig({
      ANTHROPIC_API_KEY: "sk-ant-test-123",
      ANTHROPIC_BRIEF_MODEL: "",
      ANTHROPIC_BASE_URL: "",
    });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-haiku-5-5",
      briefModel: "claude-haiku-5-5",
      baseUrl: null,
    });
  });

  test.each([
    [
      "ANTHROPIC_BASE_URL",
      "http://localhost:9000/anthropic",
      "ANTHROPIC_BASE_URL must be an absolute https URL",
    ],
    ["ANTHROPIC_BASE_URL", "anthropic", "ANTHROPIC_BASE_URL must be an absolute https URL"],
    [
      "ANTHROPIC_BRIEF_MODEL",
      "gpt-5",
      "ANTHROPIC_BRIEF_MODEL must be a Claude model id such as claude-haiku-5-5",
    ],
  ])("rejects %s=%s", (name, value, problem) => {
    expect(parseConfig({ ANTHROPIC_API_KEY: "sk-ant-test-123", [name]: value })).toEqual({
      ok: false,
      problems: [problem],
    });
  });

  test("no key, or a blank key, gives no Claude even with a model set", () => {
    const unset = parseConfig({ ANTHROPIC_MODEL: "claude-sonnet-5" });
    const blank = parseConfig({ ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: "" });
    expect(unset.ok && unset.config.anthropic).toBe(null);
    expect(blank.ok && blank.config.anthropic).toBe(null);
  });

  test("rejects a key with whitespace", () => {
    expect(parseConfig({ ANTHROPIC_API_KEY: "sk-ant test" })).toEqual({
      ok: false,
      problems: ["ANTHROPIC_API_KEY must not contain whitespace"],
    });
  });

  test("rejects a model that is not a Claude model id", () => {
    expect(parseConfig({ ANTHROPIC_API_KEY: "sk-ant-test-123", ANTHROPIC_MODEL: "gpt-5" })).toEqual(
      {
        ok: false,
        problems: ["ANTHROPIC_MODEL must be a Claude model id such as claude-haiku-5-5"],
      },
    );
  });
});

describe("parseConfig RESEARCH_TIMEOUT_MS", () => {
  test.each([
    [undefined, 8000],
    ["", 8000],
    ["700", 700],
  ])("%j gives %d ms", (raw, expected) => {
    const parsed = parseConfig({ RESEARCH_TIMEOUT_MS: raw });
    expect(parsed.ok && parsed.config.researchTimeoutMs).toBe(expected);
  });

  test.each([
    ["0", "RESEARCH_TIMEOUT_MS must be a positive number of milliseconds"],
    ["1.5", "RESEARCH_TIMEOUT_MS must be an integer"],
    ["soon", "RESEARCH_TIMEOUT_MS must be an integer"],
  ])("rejects %s", (raw, problem) => {
    expect(parseConfig({ RESEARCH_TIMEOUT_MS: raw })).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig Notion sign-in", () => {
  const KEY = Buffer.alloc(32, 9).toString("base64");
  const SIGN_IN = {
    PUBLIC_URL: "https://wingman.example.com/",
    NOTION_OAUTH_CLIENT_ID: "client-id",
    NOTION_OAUTH_CLIENT_SECRET: "client-secret",
    SECRETS_KEY: KEY,
  };

  test("all four variables turn it on, with the relay's origin and the key as bytes", () => {
    const parsed = parseConfig(SIGN_IN);
    expect(parsed.ok && parsed.config.notionOAuth).toEqual({
      clientId: "client-id",
      clientSecret: "client-secret",
      publicUrl: "https://wingman.example.com",
      secretsKey: Buffer.alloc(32, 9),
    });
  });

  test("PUBLIC_URL alone turns nothing on and is kept as its origin", () => {
    const parsed = parseConfig({ PUBLIC_URL: "https://wingman.example.com/app/" });
    expect(parsed.ok && parsed.config.notionOAuth).toBeNull();
    expect(parsed.ok && parsed.config.publicUrl).toBe("https://wingman.example.com");
  });

  test("a client id without the rest names each one missing", () => {
    expect(parseConfig({ NOTION_OAUTH_CLIENT_ID: "client-id" })).toEqual({
      ok: false,
      problems: [
        "NOTION_OAUTH_CLIENT_SECRET is required for wearers to sign in to Notion",
        "SECRETS_KEY is required for wearers to sign in to Notion",
        "PUBLIC_URL is required for wearers to sign in to Notion",
      ],
    });
  });

  test.each([
    [{ ...SIGN_IN, SECRETS_KEY: "c2hvcnQ=" }, /^SECRETS_KEY must be 32 bytes in base64/],
    [{ ...SIGN_IN, PUBLIC_URL: "wingman.example.com" }, /^PUBLIC_URL must be an http or https URL/],
  ])("rejects %j", (env, problem) => {
    const parsed = parseConfig(env);
    expect(!parsed.ok && parsed.problems).toEqual([expect.stringMatching(problem)]);
  });
});

describe("parseConfig daily allowances", () => {
  test("each wearer gets the default allowance and there is no ceiling on everyone together", () => {
    const parsed = parseConfig({});
    expect(parsed.ok && parsed.config.usage).toEqual({
      wearer: { briefs: 20, live_seconds: 7200, utterances: 300 },
      total: {},
    });
  });

  test("reads each allowance and each ceiling, minutes as seconds, and zero as a limit", () => {
    const parsed = parseConfig({
      DAILY_BRIEFS: "5",
      DAILY_LIVE_MINUTES: "0",
      DAILY_UTTERANCES: "40",
      DAILY_TOTAL_BRIEFS: "200",
      DAILY_TOTAL_LIVE_MINUTES: "600",
    });
    expect(parsed.ok && parsed.config.usage).toEqual({
      wearer: { briefs: 5, live_seconds: 0, utterances: 40 },
      total: { briefs: 200, live_seconds: 36_000 },
    });
  });

  test.each([
    [{ DAILY_BRIEFS: "-1" }, "DAILY_BRIEFS must be zero or more"],
    [{ DAILY_LIVE_MINUTES: "1.5" }, "DAILY_LIVE_MINUTES must be an integer"],
    [{ DAILY_TOTAL_BRIEFS: "many" }, "DAILY_TOTAL_BRIEFS must be an integer"],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig live conversation limits", () => {
  test("reads LIVE_RESUME_GRACE_MS and LIVE_MAX_MINUTES", () => {
    const parsed = parseConfig({ LIVE_RESUME_GRACE_MS: "5000", LIVE_MAX_MINUTES: "2" });
    expect(parsed.ok && parsed.config.live).toEqual({
      resumeGraceMs: 5000,
      maxMinutes: 2,
      cueDebounceMs: 250,
      cueMinGapMs: 4000,
      preEndpoint: false,
      experiments: new Set(["speculate", "avoid"]),
    });
  });

  test.each([
    [{}, false],
    [{ LIVE_PRE_ENDPOINT: "" }, false],
    [{ LIVE_PRE_ENDPOINT: "0" }, false],
    [{ LIVE_PRE_ENDPOINT: "false" }, false],
    [{ LIVE_PRE_ENDPOINT: "1" }, true],
  ])("%j sets pre-endpoint work to %s", (env, on) => {
    const parsed = parseConfig(env);
    expect(parsed.ok && parsed.config.live.preEndpoint).toBe(on);
  });

  test("rejects a LIVE_PRE_ENDPOINT that is not a flag", () => {
    expect(parseConfig({ LIVE_PRE_ENDPOINT: "soon" })).toEqual({
      ok: false,
      problems: ["LIVE_PRE_ENDPOINT must be 1, 0, true, or false"],
    });
  });

  test("reads CUE_DEBOUNCE_MS and CUE_MIN_GAP_MS", () => {
    const parsed = parseConfig({ CUE_DEBOUNCE_MS: "0", CUE_MIN_GAP_MS: "2500" });
    expect(parsed.ok && parsed.config.live).toMatchObject({ cueDebounceMs: 0, cueMinGapMs: 2500 });
  });

  test.each([
    [
      { LIVE_RESUME_GRACE_MS: "-1" },
      "LIVE_RESUME_GRACE_MS must be zero or a positive number of milliseconds",
    ],
    [{ LIVE_RESUME_GRACE_MS: "2.5" }, "LIVE_RESUME_GRACE_MS must be an integer"],
    [{ LIVE_MAX_MINUTES: "0" }, "LIVE_MAX_MINUTES must be a positive number of minutes"],
    [{ LIVE_MAX_MINUTES: "half" }, "LIVE_MAX_MINUTES must be an integer"],
    [
      { CUE_DEBOUNCE_MS: "-5" },
      "CUE_DEBOUNCE_MS must be zero or a positive number of milliseconds",
    ],
    [{ CUE_MIN_GAP_MS: "soon" }, "CUE_MIN_GAP_MS must be an integer"],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig COACH_EXPERIMENTS", () => {
  test("unset turns speculate and avoid on by default", () => {
    const parsed = parseConfig({});
    expect(parsed.ok && parsed.config.live.experiments).toEqual(new Set(["speculate", "avoid"]));
  });

  test.each([[{ COACH_EXPERIMENTS: "" }], [{ COACH_EXPERIMENTS: " , " }]])(
    "%j turns no experiment on",
    (env) => {
      const parsed = parseConfig(env);
      expect(parsed.ok && parsed.config.live).toEqual({
        resumeGraceMs: 120_000,
        maxMinutes: 30,
        cueDebounceMs: 250,
        cueMinGapMs: 4_000,
        preEndpoint: false,
      });
    },
  );

  test("reads one", () => {
    const parsed = parseConfig({ COACH_EXPERIMENTS: "speculate" });
    expect(parsed.ok && parsed.config.live.experiments).toEqual(new Set(["speculate"]));
  });

  test("reads several, with spaces and empty entries around them", () => {
    const parsed = parseConfig({ COACH_EXPERIMENTS: " avoid ,, speculate," });
    expect(parsed.ok && parsed.config.live.experiments).toEqual(new Set(["avoid", "speculate"]));
  });

  test("rejects a name it does not know", () => {
    expect(parseConfig({ COACH_EXPERIMENTS: "speculate,faster" })).toEqual({
      ok: false,
      problems: [
        "COACH_EXPERIMENTS must name only speculate, avoid, separated by commas; unknown: faster",
      ],
    });
  });
});

describe("parseConfig DEMO_MEETING", () => {
  test.each([
    [{}, false],
    [{ DEMO_MEETING: "" }, false],
    [{ DEMO_MEETING: "0" }, false],
    [{ DEMO_MEETING: "1" }, true],
    [{ DEMO_MEETING: "true" }, true],
  ])("%j gives the fake calendar a demo meeting: %s", (env, demoMeeting) => {
    const parsed = parseConfig(env);
    expect(parsed.ok && parsed.config.demoMeeting).toBe(demoMeeting);
  });

  test("rejects a value that is not a flag", () => {
    expect(parseConfig({ DEMO_MEETING: "yes" })).toEqual({
      ok: false,
      problems: ["DEMO_MEETING must be 1, 0, true, or false"],
    });
  });
});

describe("parseConfig brief writer", () => {
  const ENDPOINT = {
    OPENAI_COMPAT_BASE_URL: "https://res.example.services.ai.azure.com/openai/v1",
    OPENAI_COMPAT_API_KEY: "compat-test-key",
  };

  test("Claude writes briefs unless LLM_BRIEF_PROVIDER says openai", () => {
    const parsed = parseConfig(ENDPOINT);
    expect(parsed.ok && parsed.config.briefWriter).toEqual({ provider: "claude" });
  });

  test("openai defaults to luna-hermes at low reasoning effort", () => {
    const parsed = parseConfig({ ...ENDPOINT, LLM_BRIEF_PROVIDER: "openai" });
    expect(parsed.ok && parsed.config.briefWriter).toEqual({
      provider: "openai",
      model: "luna-hermes",
      reasoningEffort: "low",
    });
  });

  test("the model and effort can be set, and an empty effort means none is sent", () => {
    const parsed = parseConfig({
      ...ENDPOINT,
      LLM_BRIEF_PROVIDER: "openai",
      LLM_BRIEF_MODEL: "DeepSeek-V4.1-Flash",
      LLM_BRIEF_REASONING_EFFORT: "",
    });
    expect(parsed.ok && parsed.config.briefWriter).toEqual({
      provider: "openai",
      model: "DeepSeek-V4.1-Flash",
      reasoningEffort: "",
    });
  });

  test.each([
    [{ LLM_BRIEF_PROVIDER: "gpt" }, "LLM_BRIEF_PROVIDER must be claude, openai, or groq"],
    [{ LLM_BRIEF_PROVIDER: "groq" }, "LLM_BRIEF_PROVIDER groq needs GROQ_API_KEY"],
    [
      { LLM_BRIEF_PROVIDER: "openai" },
      "LLM_BRIEF_PROVIDER openai needs OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_API_KEY",
    ],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig OpenAI-compatible cue model", () => {
  const ENDPOINT = {
    OPENAI_COMPAT_BASE_URL: "https://res.example.services.ai.azure.com/openai/v1",
    OPENAI_COMPAT_API_KEY: "compat-test-key",
  };

  test("with a base URL and key, cues use luna-hermes with reasoning off", () => {
    const parsed = parseConfig(ENDPOINT);
    expect(parsed.ok && parsed.config.openAiCompat).toEqual({
      baseUrl: "https://res.example.services.ai.azure.com/openai/v1",
      apiKey: "compat-test-key",
      cueModel: "luna-hermes",
      reasoningEffort: "none",
    });
  });

  test("the model and effort can be set, and an empty effort means none is sent", () => {
    const parsed = parseConfig({
      ...ENDPOINT,
      LLM_CUE_MODEL: "DeepSeek-V4.1-Flash",
      LLM_CUE_REASONING_EFFORT: "",
    });
    expect(parsed.ok && parsed.config.openAiCompat).toMatchObject({
      cueModel: "DeepSeek-V4.1-Flash",
      reasoningEffort: "",
    });
  });

  test("blank endpoint variables leave the cue model unconfigured", () => {
    const parsed = parseConfig({ OPENAI_COMPAT_BASE_URL: "", OPENAI_COMPAT_API_KEY: "" });
    expect(parsed.ok && parsed.config.openAiCompat).toBeNull();
  });

  test.each([
    [
      { OPENAI_COMPAT_BASE_URL: ENDPOINT.OPENAI_COMPAT_BASE_URL },
      "OPENAI_COMPAT_API_KEY is required when OPENAI_COMPAT_BASE_URL is set",
    ],
    [
      { OPENAI_COMPAT_API_KEY: "compat-test-key" },
      "OPENAI_COMPAT_BASE_URL is required when OPENAI_COMPAT_API_KEY is set",
    ],
    [
      { ...ENDPOINT, OPENAI_COMPAT_BASE_URL: "http://res.example/openai/v1" },
      "OPENAI_COMPAT_BASE_URL must be an absolute https URL",
    ],
    [
      { ...ENDPOINT, LLM_CUE_MODEL: "luna hermes" },
      "LLM_CUE_MODEL must be a deployment or model name such as luna-hermes",
    ],
    [
      { ...ENDPOINT, LLM_CUE_REASONING_EFFORT: "None!" },
      "LLM_CUE_REASONING_EFFORT must be a reasoning effort such as none or low, or empty",
    ],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig Groq", () => {
  test("a key alone gives qwen/qwen3.8-27b on Groq with reasoning off, and moves no work to it", () => {
    const parsed = parseConfig({ GROQ_API_KEY: "groq-test-key" });
    expect(parsed.ok && parsed.config.groq).toEqual({
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "groq-test-key",
      model: "qwen/qwen3.8-27b",
      reasoningEffort: "none",
    });
    expect(parsed.ok && [parsed.config.cueProvider, parsed.config.briefWriter]).toEqual([
      null,
      { provider: "claude" },
    ]);
  });

  test("the URL, model, and effort can be set, and an empty effort means none is sent", () => {
    const parsed = parseConfig({
      GROQ_API_KEY: "groq-test-key",
      GROQ_BASE_URL: "https://groq.example/openai/v1",
      GROQ_MODEL: "qwen/qwen3.6-27b",
      GROQ_REASONING_EFFORT: "",
    });
    expect(parsed.ok && parsed.config.groq).toEqual({
      baseUrl: "https://groq.example/openai/v1",
      apiKey: "groq-test-key",
      model: "qwen/qwen3.6-27b",
      reasoningEffort: "",
    });
  });

  test("LLM_CUE_PROVIDER and LLM_BRIEF_PROVIDER pick Groq", () => {
    const parsed = parseConfig({
      GROQ_API_KEY: "groq-test-key",
      LLM_CUE_PROVIDER: "groq",
      LLM_BRIEF_PROVIDER: "groq",
    });
    expect(parsed.ok && [parsed.config.cueProvider, parsed.config.briefWriter]).toEqual([
      "groq",
      { provider: "groq" },
    ]);
  });

  test.each([
    [{ LLM_CUE_PROVIDER: "groq" }, "LLM_CUE_PROVIDER groq needs GROQ_API_KEY"],
    [
      { LLM_CUE_PROVIDER: "openai" },
      "LLM_CUE_PROVIDER openai needs OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_API_KEY",
    ],
    [{ LLM_CUE_PROVIDER: "luna" }, "LLM_CUE_PROVIDER must be openai, groq, or claude"],
    [
      { GROQ_API_KEY: "groq-test-key", GROQ_REASONING_EFFORT: "off" },
      "GROQ_REASONING_EFFORT must be one of none, default, minimal, low, medium, high, xhigh, max, or empty",
    ],
    [
      { GROQ_API_KEY: "groq-test-key", GROQ_MODEL: "qwen 3.8" },
      "GROQ_MODEL must be a Groq model id such as qwen/qwen3.8-27b",
    ],
    [
      { GROQ_API_KEY: "groq-test-key", GROQ_BASE_URL: "http://api.groq.com/openai/v1" },
      "GROQ_BASE_URL must be an absolute https URL",
    ],
  ])("rejects %j", (env, problem) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems: [problem] });
  });
});

describe("parseConfig decision model", () => {
  const DECISION = {
    DECISION_BASE_URL: "https://res.example.services.ai.azure.com/providers/microsoft/v1",
    DECISION_API_KEY: "decision-test-key",
    DECISION_MODEL: "Decision-1.1",
  };

  test("all three variables select the decision model", () => {
    const parsed = parseConfig(DECISION);
    expect(parsed.ok && parsed.config.decision).toEqual({
      baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1",
      apiKey: "decision-test-key",
      model: "Decision-1.1",
    });
  });

  test("blank variables leave the decider out", () => {
    const parsed = parseConfig({ DECISION_BASE_URL: "", DECISION_API_KEY: "", DECISION_MODEL: "" });
    expect(parsed.ok && parsed.config.decision).toBeNull();
  });

  test.each([
    [
      { DECISION_BASE_URL: DECISION.DECISION_BASE_URL },
      [
        "DECISION_API_KEY is required when DECISION_BASE_URL is set",
        "DECISION_MODEL is required when DECISION_BASE_URL is set",
      ],
    ],
    [
      { DECISION_API_KEY: "decision-test-key" },
      [
        "DECISION_BASE_URL is required when DECISION_API_KEY is set",
        "DECISION_MODEL is required when DECISION_API_KEY is set",
      ],
    ],
    [
      { DECISION_MODEL: "Decision-1.1" },
      [
        "DECISION_BASE_URL is required when DECISION_MODEL is set",
        "DECISION_API_KEY is required when DECISION_MODEL is set",
      ],
    ],
    [
      { ...DECISION, DECISION_MODEL: undefined },
      ["DECISION_MODEL is required when DECISION_BASE_URL and DECISION_API_KEY are set"],
    ],
    [
      { ...DECISION, DECISION_BASE_URL: "http://res.example/providers/microsoft/v1" },
      ["DECISION_BASE_URL must be an absolute https URL"],
    ],
    [
      { ...DECISION, DECISION_MODEL: "Decision 1.1" },
      ["DECISION_MODEL must be a deployment name such as Decision-1.1"],
    ],
  ])("rejects %j", (env, problems) => {
    expect(parseConfig(env)).toEqual({ ok: false, problems });
  });
});

describe("parseConfig DEFAULT_TIME_ZONE", () => {
  test("sets the zone the Notion dates are written in", () => {
    const parsed = parseConfig({ DEFAULT_TIME_ZONE: "Asia/Dubai" });
    expect(parsed.ok && parsed.config.timeZone).toBe("Asia/Dubai");
  });

  test("blank falls back to the process zone", () => {
    const parsed = parseConfig({ DEFAULT_TIME_ZONE: "" });
    expect(parsed.ok && parsed.config.timeZone).toBe(PROCESS_ZONE);
  });

  test("rejects a zone Intl does not know", () => {
    expect(parseConfig({ DEFAULT_TIME_ZONE: "Mars/Olympus" })).toEqual({
      ok: false,
      problems: ["DEFAULT_TIME_ZONE must be an IANA time zone such as Asia/Dubai"],
    });
  });
});
