import { MeResponseSchema } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../app";
import type { TelegramConfig } from "../config";
import { type Database, openDatabase } from "../db/database";
import { TEST_BOT_TOKEN, TEST_BOT_USERNAME } from "../ports/intercepted-bot";
import { createServices, type Services } from "../services";
import { type FakeDeps, fakeDeps } from "../testing";
import { devSlug, resolveCaller } from "./auth";
import { signInitData, telegramUserJson } from "./testing";

const NOW = "2026-11-25T10:00:00.000Z";
const AUTH_DATE = String(Date.parse(NOW) / 1000 - 60);
const BOT: TelegramConfig = { botToken: TEST_BOT_TOKEN, botUsername: TEST_BOT_USERNAME };
const FAKE_ADAPTERS = {
  calendar: "fake",
  llm: "fake",
  telegram: "fake",
  crm: "fake",
  stt: "fake",
  profile: "fake",
  research: "fake",
  social: "fake",
  cue: "fake",
};
const UNAUTHORIZED = { ok: false, error: "unauthorized" };

let db: Database;
let deps: FakeDeps;
let services: Services;

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps(NOW);
  services = createServices(db, deps, {
    telegram: null,
    deepgram: null,
    anthropic: null,
    openAiCompat: null,
    exa: null,
    notion: null,
    x: null,
    publicUrl: null,
    timeZone: "Asia/Dubai",
    deckUrl: null,
    researchTimeoutMs: 8_000,
    live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
    demoMeeting: true,
    briefWriter: { provider: "claude" },
  });
});

function initDataFor(user: Parameters<typeof telegramUserJson>[0], token = TEST_BOT_TOKEN) {
  return signInitData({ auth_date: AUTH_DATE, user: telegramUserJson(user) }, token);
}

const ADA_INIT_DATA = () =>
  initDataFor({ id: 42, first_name: "Ada", last_name: "Wearer", username: "Ada_W" });

async function me(
  config: { bot: boolean; devRoutes: boolean },
  authorization: string | undefined,
): Promise<{ status: number; body: unknown }> {
  const app = createApp({
    services,
    startedAt: new Date(NOW),
    devRoutes: config.devRoutes,
    telegram: config.bot ? BOT : null,
    miniappDist: "/nonexistent/miniapp/dist",
  });
  const res = await app.request(
    "/miniapp/api/me",
    authorization === undefined ? {} : { headers: { Authorization: authorization } },
  );
  return { status: res.status, body: await res.json() };
}

function okMe(user: object, botUsername: string | null) {
  return {
    status: 200,
    body: {
      ok: true,
      user,
      adapters: FAKE_ADAPTERS,
      devices: { count: 0, lastSeenAtIso: null },
      botUsername,
    },
  };
}

const ADA_TG = { uid: "tg:42", name: "Ada Wearer", telegramHandle: "ada_w" };
const DEV_ADA = { uid: "dev:ada-wearer", name: "Ada Wearer" };
const REJECTED = { status: 401, body: UNAUTHORIZED };

describe("mini app auth middleware", () => {
  const configs = [
    { bot: true, devRoutes: true },
    { bot: true, devRoutes: false },
    { bot: false, devRoutes: true },
    { bot: false, devRoutes: false },
  ];

  test.each(configs)("no Authorization header is 401 (%o)", async (config) => {
    expect(await me(config, undefined)).toEqual(REJECTED);
  });

  test.each(configs)("a valid tma header is 200 only with a bot (%o)", async (config) => {
    const result = await me(config, `tma ${ADA_INIT_DATA()}`);
    expect(result).toEqual(config.bot ? okMe(ADA_TG, "bc_demo_bot") : REJECTED);
    if (result.status === 200) expect(MeResponseSchema.parse(result.body)).toEqual(result.body);
  });

  test.each(configs)("a tma header signed by another bot is 401 (%o)", async (config) => {
    const otherToken = "987654321:BBH4fakeFAKEfake_fake-FAKEfake87654321";
    expect(
      await me(config, `tma ${initDataFor({ id: 42, first_name: "Ada" }, otherToken)}`),
    ).toEqual(REJECTED);
  });

  test.each(configs)("a dev header is 200 only with dev routes on (%o)", async (config) => {
    expect(await me(config, "dev Ada Wearer")).toEqual(
      config.devRoutes ? okMe(DEV_ADA, config.bot ? "bc_demo_bot" : null) : REJECTED,
    );
  });

  test.each(configs)("an unknown scheme or an empty dev name is 401 (%o)", async (config) => {
    expect(await me(config, "Bearer abc")).toEqual(REJECTED);
    expect(await me(config, "dev !!!")).toEqual(REJECTED);
    expect(await me(config, "tma")).toEqual(REJECTED);
  });

  test("tma data older than 24 hours is 401", async () => {
    const stale = signInitData(
      {
        auth_date: String(Date.parse(NOW) / 1000 - 24 * 60 * 60 - 1),
        user: telegramUserJson({ id: 42, first_name: "Ada" }),
      },
      TEST_BOT_TOKEN,
    );
    expect(await me({ bot: true, devRoutes: false }, `tma ${stale}`)).toEqual(REJECTED);
  });

  test("a tma login creates the user once and updates a changed name and handle", async () => {
    const users = () =>
      db.prepare("SELECT uid, name, telegram_user_id, telegram_handle FROM users").all();
    const bot = { bot: true, devRoutes: false };

    await me(bot, `tma ${ADA_INIT_DATA()}`);
    await me(bot, `tma ${ADA_INIT_DATA()}`);
    expect(users()).toEqual([
      { uid: "tg:42", name: "Ada Wearer", telegram_user_id: 42, telegram_handle: "ada_w" },
    ]);

    const renamed = initDataFor({ id: 42, first_name: "Ada", username: "countess" });
    expect(await me(bot, `tma ${renamed}`)).toEqual(
      okMe({ uid: "tg:42", name: "Ada", telegramHandle: "countess" }, "bc_demo_bot"),
    );
    expect(users()).toEqual([
      { uid: "tg:42", name: "Ada", telegram_user_id: 42, telegram_handle: "countess" },
    ]);
  });

  test("a dev login maps names with the same slug to one user and keeps the latest name", async () => {
    const dev = { bot: false, devRoutes: true };
    await me(dev, "dev Ada Wearer");
    expect(await me(dev, "dev  ada   WEARER ")).toEqual(
      okMe({ uid: "dev:ada-wearer", name: "ada   WEARER" }, null),
    );
    expect(db.prepare("SELECT uid, name, telegram_user_id FROM users").all()).toEqual([
      { uid: "dev:ada-wearer", name: "ada   WEARER", telegram_user_id: null },
    ]);
  });
});

describe("resolveCaller", () => {
  test("the scheme is case-insensitive", () => {
    expect(
      resolveCaller("DEV Smoke Tester", { botToken: null, devRoutes: true }, new Date()),
    ).toEqual({ kind: "dev", caller: { uid: "dev:smoke-tester", name: "Smoke Tester" } });
  });

  test("a tma user without a username has no handle", () => {
    const initData = initDataFor({ id: 7, first_name: "Nomad" });
    expect(
      resolveCaller(
        `tma ${initData}`,
        { botToken: TEST_BOT_TOKEN, devRoutes: false },
        new Date(NOW),
      ),
    ).toEqual({ kind: "telegram", telegramUserId: 7, caller: { uid: "tg:7", name: "Nomad" } });
  });

  test("a dev name over 80 characters is rejected", () => {
    expect(
      resolveCaller(`dev ${"a".repeat(81)}`, { botToken: null, devRoutes: true }, new Date()),
    ).toEqual({ kind: "rejected" });
  });
});

test.each([
  ["Smoke Tester", "smoke-tester"],
  ["  José   Ñúñez ", "jose-nunez"],
  ["a.b_c", "a-b-c"],
  ["!!!", ""],
])("devSlug(%j) is %j", (name, slug) => {
  expect(devSlug(name)).toBe(slug);
});
