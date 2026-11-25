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
      },
    });
  });

  test("relative paths resolve against the relay package directory", () => {
    expect(RELAY_DIR.endsWith(join("apps", "relay"))).toBe(true);
    expect(parseConfig({ DATABASE_PATH: "tmp/x.db" })).toEqual({
      ok: true,
      config: { port: 8787, databasePath: join(RELAY_DIR, "tmp", "x.db"), devRoutes: false },
    });
  });

  test("accepts valid overrides", () => {
    expect(parseConfig({ PORT: "9000", DATABASE_PATH: "/var/lib/backchannel/relay.db" })).toEqual({
      ok: true,
      config: { port: 9000, databasePath: "/var/lib/backchannel/relay.db", devRoutes: false },
    });
  });

  test("keeps the in-memory database path literal", () => {
    expect(parseConfig({ DATABASE_PATH: ":memory:" })).toEqual({
      ok: true,
      config: { port: 8787, databasePath: ":memory:", devRoutes: false },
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
      config: { port: 8787, databasePath: resolve(RELAY_DIR, "data/backchannel.db"), devRoutes },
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
