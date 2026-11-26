import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { expect, test, vi } from "vitest";
import { authHeaderFor, createApi } from "./api";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function recordingFetch(respond: () => Response) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(
        [...new Headers(init?.headers)].map(([name, value]) => [name.toLowerCase(), value]),
      ),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return respond();
  });
  return { calls, fetchImpl };
}

const ELENA = FIXTURE_CONTACTS[0];

test("authHeaderFor prefers Telegram initData, falls back to dev only in dev builds", () => {
  expect(authHeaderFor({ initData: "query_id=1&hash=abc", isDev: false, devName: "Ada" })).toBe(
    "tma query_id=1&hash=abc",
  );
  expect(authHeaderFor({ initData: "query_id=1&hash=abc", isDev: true, devName: "Ada" })).toBe(
    "tma query_id=1&hash=abc",
  );
  expect(authHeaderFor({ initData: "", isDev: true, devName: "Ada" })).toBe("dev Ada");
  expect(authHeaderFor({ initData: "", isDev: false, devName: "Ada" })).toBe(null);
});

test("every request carries the auth header it was created with", async () => {
  for (const authHeader of ["tma user=%7B%7D&hash=ff", "dev Ada"]) {
    const { calls, fetchImpl } = recordingFetch(() => jsonResponse(200, { ok: true }));
    await createApi({ baseUrl: "", authHeader, fetchImpl }).deleteContact("x");
    expect(calls[0]?.headers).toEqual({ authorization: authHeader });
  }
});

test("each endpoint uses its literal method and path", async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(200, { ok: true }));
  const api = createApi({ baseUrl: "https://relay.test", authHeader: "dev Ada", fetchImpl });
  await api.me();
  await api.createPairingCode();
  await api.listContacts();
  await api.addContact({ name: "Maya Patel", company: "Even", telegramHandle: "maya_p" });
  await api.deleteContact("elena-volkova");
  await api.loadDemoContacts();
  await api.listConversations();
  await api.getConversation("conv 1/a");
  await api.getPlaybook();
  await api.getProfile();
  expect(calls.map(({ method, url, body }) => [method, url, body])).toEqual([
    ["GET", "https://relay.test/miniapp/api/me", undefined],
    ["POST", "https://relay.test/miniapp/api/pairing-code", undefined],
    ["GET", "https://relay.test/miniapp/api/contacts", undefined],
    [
      "POST",
      "https://relay.test/miniapp/api/contacts",
      { name: "Maya Patel", company: "Even", telegramHandle: "maya_p" },
    ],
    ["DELETE", "https://relay.test/miniapp/api/contacts/elena-volkova", undefined],
    ["POST", "https://relay.test/miniapp/api/demo-contacts", undefined],
    ["GET", "https://relay.test/miniapp/api/conversations", undefined],
    ["GET", "https://relay.test/miniapp/api/conversations/conv%201%2Fa", undefined],
    ["GET", "https://relay.test/miniapp/api/playbook", undefined],
    ["GET", "https://relay.test/miniapp/api/profile", undefined],
  ]);
  expect(calls[3]?.headers).toEqual({
    authorization: "dev Ada",
    "content-type": "application/json",
  });
});

test("a valid body comes back parsed", async () => {
  const body = { ok: true, code: "123456", expiresAtIso: "2026-11-25T12:10:00.000Z" };
  const { fetchImpl } = recordingFetch(() => jsonResponse(200, body));
  const api = createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl });
  expect(await api.createPairingCode()).toEqual(body);
});

test("a body that breaks the schema becomes an error result", async () => {
  const { fetchImpl } = recordingFetch(() =>
    jsonResponse(200, { ok: true, contacts: [{ ...ELENA, telegramHandle: "@elena" }] }),
  );
  const api = createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl });
  expect(await api.listContacts()).toEqual({ ok: false, error: "bad_response", status: 200 });
});

test("a 2xx body that is not JSON becomes an error result", async () => {
  const { fetchImpl } = recordingFetch(() => new Response("<html></html>", { status: 200 }));
  const api = createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl });
  expect(await api.me()).toEqual({ ok: false, error: "bad_response", status: 200 });
});

test("HTTP 401 maps to unauthorized with or without an error body", async () => {
  const bare = recordingFetch(() => new Response("Unauthorized", { status: 401 }));
  expect(
    await createApi({ baseUrl: "", authHeader: "tma x", fetchImpl: bare.fetchImpl }).me(),
  ).toEqual({ ok: false, error: "unauthorized", status: 401 });

  const coded = recordingFetch(() => jsonResponse(401, { ok: false, error: "unauthorized" }));
  expect(
    await createApi({ baseUrl: "", authHeader: "tma x", fetchImpl: coded.fetchImpl }).me(),
  ).toEqual({ ok: false, error: "unauthorized", status: 401 });
});

test("an error body's code wins, and an unknown status without one is named by number", async () => {
  const coded = recordingFetch(() => jsonResponse(404, { ok: false, error: "not_found" }));
  expect(
    await createApi({ baseUrl: "", authHeader: "dev A", fetchImpl: coded.fetchImpl }).deleteContact(
      "gone",
    ),
  ).toEqual({ ok: false, error: "not_found", status: 404 });

  const bare = recordingFetch(() => new Response("", { status: 502 }));
  expect(
    await createApi({ baseUrl: "", authHeader: "dev A", fetchImpl: bare.fetchImpl }).getPlaybook(),
  ).toEqual({ ok: false, error: "http_502", status: 502 });
});

test("each coach endpoint turns a body that breaks its schema into an error result", async () => {
  const bodies = [
    { ok: true, conversations: [{ conversationId: "c1", personName: "Tim Cook" }] },
    { ok: true, conversation: { minutes: 3 } },
    { ok: true, lessons: [{ text: "Lead with the project" }], notionUrl: null },
    { ok: true, profile: { name: "Om", preview: "x", notionUrl: "ftp://notion.so/x" } },
  ];
  let next = 0;
  const { fetchImpl } = recordingFetch(() => jsonResponse(200, bodies[next++]));
  const api = createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl });
  const results = [
    await api.listConversations(),
    await api.getConversation("c1"),
    await api.getPlaybook(),
    await api.getProfile(),
  ];
  expect(results).toEqual(bodies.map(() => ({ ok: false, error: "bad_response", status: 200 })));
});

test("a 404 on a coach endpoint maps to not_found, with or without an error body", async () => {
  const bare = recordingFetch(() => new Response("404 Not Found", { status: 404 }));
  const bareApi = createApi({ baseUrl: "", authHeader: "dev A", fetchImpl: bare.fetchImpl });
  const coded = recordingFetch(() => jsonResponse(404, { ok: false, error: "not_found" }));
  const codedApi = createApi({ baseUrl: "", authHeader: "dev A", fetchImpl: coded.fetchImpl });
  const notFound = { ok: false, error: "not_found", status: 404 };
  for (const api of [bareApi, codedApi]) {
    expect([
      await api.listConversations(),
      await api.getConversation("c1"),
      await api.getPlaybook(),
      await api.getProfile(),
    ]).toEqual([notFound, notFound, notFound, notFound]);
  }
});

test("a thrown fetch maps to network", async () => {
  const fetchImpl = vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });
  const api = createApi({ baseUrl: "", authHeader: "dev Ada", fetchImpl });
  expect(await api.me()).toEqual({ ok: false, error: "network", status: 0 });
});
