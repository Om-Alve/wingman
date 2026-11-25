import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { parseConfig, RELAY_DIR } from "./config";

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

describe("parseConfig Anthropic", () => {
  test("a key alone selects Claude with the claude-haiku-5-5 model", () => {
    const parsed = parseConfig({ ANTHROPIC_API_KEY: "sk-ant-test-123" });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-haiku-5-5",
    });
  });

  test("ANTHROPIC_MODEL overrides the model", () => {
    const parsed = parseConfig({
      ANTHROPIC_API_KEY: "sk-ant-test-123",
      ANTHROPIC_MODEL: "claude-sonnet-5",
    });
    expect(parsed.ok && parsed.config.anthropic).toEqual({
      apiKey: "sk-ant-test-123",
      model: "claude-sonnet-5",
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
