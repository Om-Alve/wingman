import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { parseConfig, RELAY_DIR, REPO_ROOT } from "./config";

const DEFAULT_MINIAPP_DIST = join(REPO_ROOT, "apps", "miniapp", "dist");

const PROCESS_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

describe("parseConfig", () => {
  test("applies defaults on an empty env", () => {
    expect(parseConfig({})).toEqual({
      ok: true,
      config: {
        port: 8787,
        databasePath: resolve(RELAY_DIR, "data/backchannel.db"),
        devRoutes: false,
        telegram: null,
        deepgram: null,
        anthropic: null,
        openAiCompat: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        publicUrl: null,
        miniappDist: DEFAULT_MINIAPP_DIST,
        timeZone: PROCESS_ZONE,
        deckUrl: null,
        researchTimeoutMs: 8000,
        live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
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
        telegram: null,
        deepgram: null,
        anthropic: null,
        openAiCompat: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        publicUrl: null,
        miniappDist: DEFAULT_MINIAPP_DIST,
        timeZone: PROCESS_ZONE,
        deckUrl: null,
        researchTimeoutMs: 8000,
        live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
      },
    });
  });

  test("accepts valid overrides", () => {
    expect(parseConfig({ PORT: "9000", DATABASE_PATH: "/var/lib/backchannel/relay.db" })).toEqual({
      ok: true,
      config: {
        port: 9000,
        databasePath: "/var/lib/backchannel/relay.db",
        devRoutes: false,
        telegram: null,
        deepgram: null,
        anthropic: null,
        openAiCompat: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        publicUrl: null,
        miniappDist: DEFAULT_MINIAPP_DIST,
        timeZone: PROCESS_ZONE,
        deckUrl: null,
        researchTimeoutMs: 8000,
        live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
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
        telegram: null,
        deepgram: null,
        anthropic: null,
        openAiCompat: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        publicUrl: null,
        miniappDist: DEFAULT_MINIAPP_DIST,
        timeZone: PROCESS_ZONE,
        deckUrl: null,
        researchTimeoutMs: 8000,
        live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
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
        databasePath: resolve(RELAY_DIR, "data/backchannel.db"),
        devRoutes,
        telegram: null,
        deepgram: null,
        anthropic: null,
        openAiCompat: null,
        decision: null,
        exa: null,
        notion: null,
        x: null,
        publicUrl: null,
        miniappDist: DEFAULT_MINIAPP_DIST,
        timeZone: PROCESS_ZONE,
        deckUrl: null,
        researchTimeoutMs: 8000,
        live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
        demoMeeting: false,
        briefWriter: { provider: "claude" },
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

describe("parseConfig Telegram", () => {
  const TOKEN = "123456789:AAH4fakeFAKEfake_fake-FAKEfake12345678";

  test("both variables set gives the bot token and username", () => {
    const parsed = parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: "bc_demo_bot" });
    expect(parsed.ok && parsed.config.telegram).toEqual({
      botToken: TOKEN,
      botUsername: "bc_demo_bot",
    });
  });

  test("neither variable set, or both blank, gives no Telegram", () => {
    const unset = parseConfig({});
    const blank = parseConfig({ TELEGRAM_BOT_TOKEN: "", TELEGRAM_BOT_USERNAME: "" });
    expect(unset.ok && unset.config.telegram).toBe(null);
    expect(blank.ok && blank.config.telegram).toBe(null);
  });

  test("a token without a username names the missing username", () => {
    expect(parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN })).toEqual({
      ok: false,
      problems: ["TELEGRAM_BOT_USERNAME is required when TELEGRAM_BOT_TOKEN is set"],
    });
  });

  test("a username without a token names the missing token", () => {
    expect(parseConfig({ TELEGRAM_BOT_USERNAME: "bc_demo_bot" })).toEqual({
      ok: false,
      problems: ["TELEGRAM_BOT_TOKEN is required when TELEGRAM_BOT_USERNAME is set"],
    });
  });

  test.each([
    ["no colon", "123456789AAH4fakeFAKEfake_fake-FAKEfake12345678"],
    ["a non-numeric bot id", "bot:AAH4fakeFAKEfake_fake-FAKEfake12345678"],
    ["a short secret", "123456789:tooShort"],
    ["a character outside the url-safe set", "123456789:AAH4fakeFAKEfake_fake-FAKEfake1234567+"],
  ])("rejects a token with %s", (_label, token) => {
    expect(
      parseConfig({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_BOT_USERNAME: "bc_demo_bot" }),
    ).toEqual({
      ok: false,
      problems: ["TELEGRAM_BOT_TOKEN must look like <digits>:<35 or more letters, digits, _ or ->"],
    });
  });

  test("rejects a username given with @", () => {
    expect(
      parseConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: "@bc_demo_bot" }),
    ).toEqual({
      ok: false,
      problems: [
        "TELEGRAM_BOT_USERNAME must be the bot username without @, 5 to 32 letters, digits, or _",
      ],
    });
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

describe("parseConfig live conversation limits", () => {
  test("reads LIVE_RESUME_GRACE_MS and LIVE_MAX_MINUTES", () => {
    const parsed = parseConfig({ LIVE_RESUME_GRACE_MS: "5000", LIVE_MAX_MINUTES: "2" });
    expect(parsed.ok && parsed.config.live).toEqual({
      resumeGraceMs: 5000,
      maxMinutes: 2,
      cueDebounceMs: 250,
      cueMinGapMs: 4000,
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
    [{ LLM_BRIEF_PROVIDER: "gpt" }, "LLM_BRIEF_PROVIDER must be claude or openai"],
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

describe("parseConfig PUBLIC_URL", () => {
  test.each([
    ["https://bc.trycloudflare.com", "https://bc.trycloudflare.com"],
    ["https://bc.trycloudflare.com/", "https://bc.trycloudflare.com"],
    ["https://relay.example/backchannel/", "https://relay.example/backchannel"],
    ["https://relay.example:8443", "https://relay.example:8443"],
  ])("accepts %s as %s", (raw, publicUrl) => {
    const parsed = parseConfig({ PUBLIC_URL: raw });
    expect(parsed.ok && parsed.config.publicUrl).toBe(publicUrl);
  });

  test("unset or blank gives no public URL", () => {
    const unset = parseConfig({});
    const blank = parseConfig({ PUBLIC_URL: "" });
    expect(unset.ok && unset.config.publicUrl).toBe(null);
    expect(blank.ok && blank.config.publicUrl).toBe(null);
  });

  test("rejects http, because Telegram opens Mini Apps only over HTTPS", () => {
    expect(parseConfig({ PUBLIC_URL: "http://localhost:8787" })).toEqual({
      ok: false,
      problems: [
        "PUBLIC_URL must start with https://, because Telegram opens Mini Apps only over HTTPS",
      ],
    });
  });

  test.each(["not a url", "bc.trycloudflare.com", "/miniapp"])("rejects %j", (raw) => {
    expect(parseConfig({ PUBLIC_URL: raw })).toEqual({
      ok: false,
      problems: ["PUBLIC_URL must be an absolute https:// URL"],
    });
  });

  test("rejects a query or fragment", () => {
    expect(parseConfig({ PUBLIC_URL: "https://relay.example/?x=1" })).toEqual({
      ok: false,
      problems: ["PUBLIC_URL must not have a query or fragment"],
    });
  });
});

describe("parseConfig MINIAPP_DIST", () => {
  test("defaults to apps/miniapp/dist under the repository root", () => {
    expect(REPO_ROOT).toBe(resolve(RELAY_DIR, "..", ".."));
    const parsed = parseConfig({});
    expect(parsed.ok && parsed.config.miniappDist).toBe(join(REPO_ROOT, "apps/miniapp/dist"));
  });

  test("a relative path resolves against the repository root, an absolute one stays", () => {
    const relative = parseConfig({ MINIAPP_DIST: "build/miniapp" });
    const absolute = parseConfig({ MINIAPP_DIST: "/srv/miniapp" });
    expect(relative.ok && relative.config.miniappDist).toBe(join(REPO_ROOT, "build", "miniapp"));
    expect(absolute.ok && absolute.config.miniappDist).toBe("/srv/miniapp");
  });
});

describe("parseConfig follow-ups", () => {
  test("DEFAULT_TIME_ZONE and DECK_URL set the zone and the deck link", () => {
    const parsed = parseConfig({
      DEFAULT_TIME_ZONE: "Asia/Dubai",
      DECK_URL: "https://example.com/deck",
    });
    expect(parsed.ok && [parsed.config.timeZone, parsed.config.deckUrl]).toEqual([
      "Asia/Dubai",
      "https://example.com/deck",
    ]);
  });

  test("blank values fall back to the process zone and no deck", () => {
    const parsed = parseConfig({ DEFAULT_TIME_ZONE: "", DECK_URL: "" });
    expect(parsed.ok && [parsed.config.timeZone, parsed.config.deckUrl]).toEqual([
      PROCESS_ZONE,
      null,
    ]);
  });

  test("rejects a zone Intl does not know", () => {
    expect(parseConfig({ DEFAULT_TIME_ZONE: "Mars/Olympus" })).toEqual({
      ok: false,
      problems: ["DEFAULT_TIME_ZONE must be an IANA time zone such as Asia/Dubai"],
    });
  });

  test.each([
    ["an http URL", "http://example.com/deck"],
    ["a relative path", "/deck.pdf"],
  ])("rejects a deck URL that is %s", (_label, url) => {
    expect(parseConfig({ DECK_URL: url })).toEqual({
      ok: false,
      problems: ["DECK_URL must be an absolute https URL"],
    });
  });
});
