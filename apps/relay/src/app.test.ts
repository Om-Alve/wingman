import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "./app";
import { openDatabase } from "./db/database";
import { webhookSecret } from "./ports/telegram-bot";
import { createServices, type Services } from "./services";
import { type FakeDeps, fakeDeps, OFFLINE_CONFIG } from "./testing";

let deps: FakeDeps;
let services: Services;

const OWNER = { uid: "demo", name: "Om Alve" };

function appWith(devRoutes: boolean) {
  return createApp({
    services,
    startedAt: new Date("2026-11-25T10:00:00.000Z"),
    devRoutes,
    owner: OWNER,
  });
}

function postJson(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

const BOT_TOKEN = "123:test";

type TelegramSent = { chatId: unknown; text: unknown };

// Services with a bot whose Telegram API is a fake that records each message sent.
function telegramServices(ownerChatId: string | null): { sent: TelegramSent[] } {
  const sent: TelegramSent[] = [];
  const telegramFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = String(input).split("/").at(-1);
    const body = JSON.parse(String(init?.body ?? "{}")) as { chat_id?: unknown; text?: unknown };
    if (method === "sendMessage") sent.push({ chatId: body.chat_id, text: body.text });
    const result = method === "getMe" ? { username: "wingman_bot" } : true;
    return new Response(JSON.stringify({ ok: true, result }));
  }) as typeof fetch;
  services = createServices(
    openDatabase(":memory:"),
    { ...deps, telegramFetch },
    { ...OFFLINE_CONFIG, telegram: { botToken: BOT_TOKEN, ownerChatId } },
  );
  return { sent };
}

const startUpdate = (code: string, chatId: number) => ({
  update_id: 1,
  message: { message_id: 1, text: `/start ${code}`, chat: { id: chatId, type: "private" } },
});

function webhook(update: unknown, secret = webhookSecret(BOT_TOKEN)): RequestInit {
  const init = postJson(update);
  return {
    ...init,
    headers: {
      ...(init.headers as Record<string, string>),
      "X-Telegram-Bot-Api-Secret-Token": secret,
    },
  };
}

async function connectTelegram(app: ReturnType<typeof appWith>, token: string, chatId: number) {
  const res = await app.request("/me/telegram/connect", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const { url } = (await res.json()) as { url: string };
  const code = new URL(url).searchParams.get("start") ?? "";
  await app.request("/telegram/webhook", webhook(startUpdate(code, chatId)));
}

beforeEach(() => {
  deps = fakeDeps("2026-11-25T10:01:30.900Z", { codes: ["482913"], tokens: ["tok_demo"] });
  services = createServices(openDatabase(":memory:"), deps, OFFLINE_CONFIG);
});

describe("relay app", () => {
  test("GET /health reports service, protocol, database, uptime, and adapters", async () => {
    const res = await appWith(false).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: "wingman-relay",
      protocol: 1,
      database: "ok",
      uptimeSeconds: 90,
      adapters: {
        calendar: "fake",
        llm: "fake",
        crm: "fake",
        stt: "fake",
        profile: "fake",
        research: "fake",
        social: "fake",
        cue: "fake",
      },
    });
  });

  test("a wearer's debriefs reach only the Telegram chat they connected, the owner's .env's", async () => {
    expect(services.telegram(OWNER.uid)).toBeNull();
    expect(services.telegramAccounts).toBeNull();
    const telegram = telegramServices("42");
    const ada = services.pairing.signUp("Ada").deviceToken;
    const bo = services.pairing.signUp("Bo").deviceToken;
    const adaUid = services.pairing.authenticate(ada)?.uid ?? "";
    const boUid = services.pairing.authenticate(bo)?.uid ?? "";
    expect(services.telegram(adaUid)).toBeNull();

    const app = appWith(false);
    await connectTelegram(app, ada, 1001);
    expect(services.telegram(boUid)).toBeNull();
    await connectTelegram(app, bo, 2002);
    telegram.sent.length = 0;
    await services.telegram(adaUid)?.send("a");
    await services.telegram(boUid)?.send("b");
    await services.telegram(OWNER.uid)?.send("o");
    expect(telegram.sent).toEqual([
      { chatId: "1001", text: "a" },
      { chatId: "2002", text: "b" },
      { chatId: "42", text: "o" },
    ]);
  });

  test("a wearer connects Telegram by pressing Start, proven by the webhook secret", async () => {
    const telegram = telegramServices(null);
    const token = services.pairing.signUp("Ada").deviceToken;
    const app = appWith(false);
    const auth = { Authorization: `Bearer ${token}` };
    const telegramState = async () =>
      (
        (await (await app.request("/me", { headers: auth })).json()) as {
          account: { telegram: unknown };
        }
      ).account.telegram;
    expect(await telegramState()).toEqual({ state: "disconnected" });

    const res = await app.request("/me/telegram/connect", { method: "POST", headers: auth });
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/t\.me\/wingman_bot\?start=[A-Za-z0-9_-]+$/);
    const code = new URL(url).searchParams.get("start") ?? "";

    const forged = await app.request(
      "/telegram/webhook",
      webhook(startUpdate(code, 1001), "wrong"),
    );
    expect(forged.status).toBe(401);
    const missing = await app.request("/telegram/webhook", {
      ...postJson(startUpdate(code, 1001)),
    });
    expect(missing.status).toBe(401);
    expect(await telegramState()).toEqual({ state: "disconnected" });
    expect(telegram.sent).toEqual([]);

    const ok = await app.request("/telegram/webhook", webhook(startUpdate(code, 1001)));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(await telegramState()).toEqual({ state: "connected" });
    expect(telegram.sent).toEqual([
      { chatId: "1001", text: "Connected. Wingman will send your debriefs here." },
    ]);

    await app.request("/telegram/webhook", webhook(startUpdate(code, 2002)));
    expect(telegram.sent.at(-1)?.chatId).toBe("2002");
    expect(services.telegram(services.pairing.authenticate(token)?.uid ?? "")).not.toBeNull();
    const ignored = await app.request("/telegram/webhook", webhook({ junk: true }));
    expect(ignored.status).toBe(200);

    const gone = await app.request("/me/telegram", { method: "DELETE", headers: auth });
    expect(((await gone.json()) as { account: { telegram: unknown } }).account.telegram).toEqual({
      state: "disconnected",
    });
  });

  test("without a bot, the Telegram routes are unavailable and the webhook refuses", async () => {
    const token = services.pairing.signUp("Ada").deviceToken;
    const app = appWith(false);
    const res = await app.request("/me/telegram/connect", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "telegram_unavailable" });
    const hook = await app.request("/telegram/webhook", webhook(startUpdate("x", 1), ""));
    expect(hook.status).toBe(401);
  });

  test("with a Deepgram key, /health reports live stt and the fake stt routes are gone", async () => {
    services = createServices(openDatabase(":memory:"), deps, {
      deepgram: { apiKey: "dg_test_key", model: "nova-3" },
      anthropic: null,
      openAiCompat: null,
      exa: null,
      notion: null,
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    });
    const app = appWith(true);
    const health = await app.request("/health");
    expect(await health.json()).toMatchObject({
      adapters: { calendar: "fake", llm: "fake", crm: "fake", stt: "live" },
    });
    const script = await app.request("/dev/stt/script", postJson({ transcripts: ["hi"] }));
    const last = await app.request("/dev/stt/last");
    const live = await app.request("/dev/stt/live-script", postJson({ segments: [] }));
    expect([script.status, last.status, live.status]).toEqual([404, 404, 404]);
  });

  test("with an Exa key, /health reports live research and the other sources stay fake", async () => {
    services = createServices(openDatabase(":memory:"), deps, {
      deepgram: null,
      anthropic: null,
      openAiCompat: null,
      exa: { apiKey: "exa-test-key" },
      notion: null,
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    });
    const health = await appWith(false).request("/health");
    expect(await health.json()).toMatchObject({
      adapters: { profile: "fake", research: "live", social: "fake" },
    });
  });

  test("with a Notion token and profile page, /health reports a live profile", async () => {
    services = createServices(openDatabase(":memory:"), deps, {
      deepgram: null,
      anthropic: null,
      openAiCompat: null,
      exa: null,
      notion: {
        token: "ntn_test_token",
        profilePageId: "42466104-aee5-80a1-b9c1-e4c5d6f7a8b9",
        playbookPageId: null,
        parentPageId: null,
        conversationsDbId: null,
        conversationsDataSourceId: null,
        peopleDbId: null,
        peopleDataSourceId: null,
        wearerName: null,
        testPrefix: null,
      },
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    });
    const health = await appWith(false).request("/health");
    expect(await health.json()).toMatchObject({
      adapters: { profile: "live", research: "fake", social: "fake" },
    });
  });

  test("with an X token, /health reports live social", async () => {
    services = createServices(openDatabase(":memory:"), deps, {
      deepgram: null,
      anthropic: null,
      openAiCompat: null,
      exa: null,
      notion: null,
      x: { bearerToken: "x-test-token" },
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    });
    const health = await appWith(false).request("/health");
    expect(await health.json()).toMatchObject({
      adapters: { profile: "fake", research: "fake", social: "live" },
    });
  });

  test("with an Anthropic key, /health reports live llm", async () => {
    services = createServices(openDatabase(":memory:"), deps, {
      deepgram: null,
      anthropic: {
        apiKey: "sk-ant-test-key",
        model: "claude-haiku-5-5",
        briefModel: "claude-haiku-5-5",
        baseUrl: null,
      },
      openAiCompat: null,
      exa: null,
      notion: null,
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    });
    const health = await appWith(false).request("/health");
    expect(await health.json()).toMatchObject({
      adapters: { calendar: "fake", llm: "live", crm: "fake", stt: "fake" },
    });
  });

  test("/health reports live cues from the OpenAI-compatible endpoint, else from Claude", async () => {
    const config = {
      deepgram: null,
      anthropic: null,
      openAiCompat: {
        baseUrl: "https://res.example/openai/v1",
        apiKey: "compat-test-key",
        cueModel: "luna-hermes",
        reasoningEffort: "none",
      },
      exa: null,
      notion: null,
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" } as const,
    };
    services = createServices(openDatabase(":memory:"), deps, config);
    expect(await (await appWith(false).request("/health")).json()).toMatchObject({
      adapters: { llm: "fake", cue: "live" },
    });
    expect(services.cueModel).toBe("luna-hermes");

    services = createServices(openDatabase(":memory:"), deps, {
      ...config,
      openAiCompat: null,
      anthropic: {
        apiKey: "sk-ant-test-key",
        model: "claude-opus-5-5",
        briefModel: "claude-opus-5-5",
        baseUrl: null,
      },
    });
    expect(await (await appWith(false).request("/health")).json()).toMatchObject({
      adapters: { llm: "live", cue: "live" },
    });
    expect(services.cueModel).toBe("claude-opus-5-5");
  });

  test("dev stt routes script the fake and report the last finished stream", async () => {
    const app = appWith(true);
    const before = await app.request("/dev/stt/last");
    expect(before.status).toBe(404);
    expect(await before.json()).toEqual({ ok: false, error: "not_found" });

    const scripted = await app.request(
      "/dev/stt/script",
      postJson({ transcripts: ["Tim Cook from Apple", "Elena"] }),
    );
    expect(await scripted.json()).toEqual({ ok: true });

    const stream = services.stt.open({ hints: [], onInterim: () => undefined });
    stream.write(new Uint8Array(3200));
    stream.write(new Uint8Array(3200));
    expect(await stream.finish()).toBe("Tim Cook from Apple");

    const last = await app.request("/dev/stt/last");
    expect(last.status).toBe(200);
    expect(await last.json()).toEqual({ ok: true, frames: 2, bytes: 6400 });
  });

  test("POST /dev/stt/live-script scripts the fake live stream by frame count", async () => {
    const app = appWith(true);
    const scripted = await app.request(
      "/dev/stt/live-script",
      postJson({
        segments: [
          { afterFrames: 1, speaker: 0, text: "Hi", final: false, turnEnd: false },
          { afterFrames: 2, speaker: 0, text: "Hi there.", final: true, turnEnd: true },
        ],
      }),
    );
    expect(await scripted.json()).toEqual({ ok: true });

    const segments: unknown[] = [];
    const stream = services.stt.openLive({
      hints: [],
      onSegment: (segment) => segments.push(segment),
      onError: () => undefined,
    });
    stream.write(new Uint8Array(3200));
    stream.write(new Uint8Array(3200));
    expect(segments).toEqual([
      { speaker: 0, text: "Hi", final: false, turnEnd: false },
      { speaker: 0, text: "Hi there.", final: true, turnEnd: true },
    ]);
  });

  test.each([
    { segments: [{ afterFrames: -1, speaker: 0, text: "Hi", final: true, turnEnd: true }] },
    { segments: [{ afterFrames: 1, speaker: "me", text: "Hi", final: true, turnEnd: true }] },
    { segments: "Hi" },
  ])("POST /dev/stt/live-script rejects %j", async (body) => {
    const res = await appWith(true).request("/dev/stt/live-script", postJson(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
  });

  test("POST /dev/research/script replaces the fake research script", async () => {
    const app = appWith(true);
    const scripted = await app.request(
      "/dev/research/script",
      postJson({ fail: ["posts", "x"], delayMs: 300 }),
    );
    expect(await scripted.json()).toEqual({
      ok: true,
      script: { fail: ["posts", "x"], hang: [], delayMs: 300 },
    });

    const reset = await app.request("/dev/research/script", postJson({ hang: ["people"] }));
    expect(await reset.json()).toEqual({
      ok: true,
      script: { fail: [], hang: ["people"], delayMs: 0 },
    });
    expect(services.fakes.research?.current()).toEqual({ fail: [], hang: ["people"], delayMs: 0 });
  });

  test.each([{ fail: ["writing"] }, { hang: "people" }, { delayMs: -1 }, "nope"])(
    "POST /dev/research/script rejects %j",
    async (body) => {
      const res = await appWith(true).request("/dev/research/script", postJson(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
    },
  );

  test("without dev routes there is no research script route", async () => {
    const res = await appWith(false).request("/dev/research/script", postJson({}));
    expect(res.status).toBe(404);
  });

  test("POST /dev/stt/script rejects a body without a string array", async () => {
    const res = await appWith(true).request("/dev/stt/script", postJson({ transcripts: "hi" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
  });

  test("CORS allows any origin", async () => {
    const res = await appWith(false).request("/health", {
      headers: { Origin: "https://plugin.example" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("unknown routes return a JSON 404", async () => {
    const res = await appWith(false).request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("POST /dev/pairing-code is a 404 when dev routes are off", async () => {
    const res = await appWith(false).request("/dev/pairing-code", { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test.each([
    ["POST", "/dev/stt/script"],
    ["GET", "/dev/stt/last"],
    ["POST", "/dev/stt/live-script"],
    ["GET", "/dev/calendar/events"],
    ["GET", "/dev/crm/people"],
    ["GET", "/dev/crm/coach"],
    ["POST", "/dev/debrief/lessons"],
  ])("%s %s is a 404 when dev routes are off", async (method, path) => {
    const res = await appWith(false).request(path, {
      method,
      ...(method === "POST" ? postJson({ introId: "i_1", accepted: true }) : {}),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test.each([
    ["POST", "/dev/telegram/answer"],
    ["GET", "/dev/telegram/outbox"],
    ["POST", "/dev/telegram/reach-wearer"],
    ["GET", "/dev/crm/rows"],
  ])("%s %s no longer exists with dev routes on", async (method, path) => {
    const res = await appWith(true).request(path, { method });
    expect(res.status).toBe(404);
  });

  test("dev coach routes script the debrief's lessons and show the fake CRM's writes", async () => {
    const app = appWith(true);
    const scripted = await app.request(
      "/dev/debrief/lessons",
      postJson({ lessons: ["Ask for the decider."] }),
    );
    expect(await scripted.json()).toEqual({ ok: true });
    expect(services.fakes.debrief?.lessons).toEqual(["Ask for the decider."]);
    const refused = await app.request("/dev/debrief/lessons", postJson({ lessons: [""] }));
    expect(refused.status).toBe(400);

    await services
      .records(OWNER.uid)
      .lessons.addLessons({ lessons: ["Ask early."], dateIso: "2026-11-26", about: "Tim" });
    const coach = await app.request("/dev/crm/coach");
    expect(await coach.json()).toEqual({
      ok: true,
      conversations: [],
      people: [],
      lessons: ["Nov 26 (Tim): Ask early."],
    });
  });

  test("POST /dev/notion/cleanup runs the Notion cleanup and drops the cached playbook", async () => {
    let invalidated = 0;
    services = {
      ...services,
      notionCleanup: async () => ({ conversations: 1, people: 1, lessons: 2 }),
      profile: { ...services.profile, invalidatePlaybook: () => void invalidated++ },
    };
    const res = await appWith(true).request("/dev/notion/cleanup", { method: "POST" });
    expect([res.status, await res.json(), invalidated]).toEqual([
      200,
      { ok: true, removed: { conversations: 1, people: 1, lessons: 2 } },
      1,
    ]);
    const off = await appWith(false).request("/dev/notion/cleanup", { method: "POST" });
    expect(off.status).toBe(404);
  });

  test("a failed Notion cleanup answers 502 with the Notion error", async () => {
    services = {
      ...services,
      notionCleanup: async () => {
        throw new Error("Notion: 429 rate_limited");
      },
    };
    const res = await appWith(true).request("/dev/notion/cleanup", { method: "POST" });
    expect([res.status, await res.json()]).toEqual([
      502,
      { ok: false, error: "Notion: 429 rate_limited" },
    ]);
  });

  test("without a live, prefixed Notion CRM there is no cleanup route", async () => {
    expect(services.notionCleanup).toBe(null);
    const res = await appWith(true).request("/dev/notion/cleanup", { method: "POST" });
    expect(res.status).toBe(404);
  });

  test("dev pairing code, then POST /pair, yields a token for the demo user", async () => {
    const app = appWith(true);
    const issued = await app.request("/dev/pairing-code", { method: "POST" });
    expect(issued.status).toBe(200);
    expect(await issued.json()).toEqual({
      ok: true,
      code: "482913",
      expiresAtIso: "2026-11-25T10:11:30.900Z",
    });

    const paired = await app.request("/pair", postJson({ code: "482913" }));
    expect(paired.status).toBe(200);
    expect(await paired.json()).toEqual({ ok: true, deviceToken: "tok_demo" });
    expect(services.pairing.authenticate("tok_demo")).toEqual({ uid: "demo" });
    expect(services.contacts.search("demo", "Elena")[0]?.id).toBe("elena-volkova");

    const again = await app.request("/pair", postJson({ code: "482913" }));
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ ok: false, error: "already_used" });
  });

  test("POST /pair with an unknown code is a 400", async () => {
    const res = await appWith(false).request("/pair", postJson({ code: "000000" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "unknown_code" });
  });

  test.each([
    ["a missing code", JSON.stringify({})],
    ["a numeric code", JSON.stringify({ code: 482913 })],
    ["invalid JSON", "{nope"],
  ])("POST /pair rejects %s as bad_request", async (_label, body) => {
    const res = await appWith(false).request("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
  });
});
