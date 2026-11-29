import { AccountReplySchema, NotionConnectReplySchema, SignupReplySchema } from "@wingman/shared";
import type { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../app";
import { OWNER_UID } from "../config";
import { openDatabase } from "../db/database";
import { createFakeNotion, type FakeNotion } from "../notion/fake-notion";
import { createServices, type Services } from "../services";
import { fakeDeps, OFFLINE_CONFIG } from "../testing";

let notion: FakeNotion;
let services: Services;
let app: Hono;

beforeEach(() => {
  notion = createFakeNotion();
  const deps = fakeDeps("2026-11-29T10:00:00.000Z", {
    ids: ["u_ada", "u_bo"],
    tokens: ["tok_ada", "tok_bo", "state_1", "state_2"],
  });
  services = createServices(
    openDatabase(":memory:"),
    { ...deps, notionFetch: notion.fetchImpl },
    {
      ...OFFLINE_CONFIG,
      notionOAuth: {
        clientId: "client",
        clientSecret: "secret",
        publicUrl: "https://relay.example",
        secretsKey: Buffer.alloc(32, 1),
      },
    },
  );
  app = createApp({
    services,
    startedAt: deps.now(),
    devRoutes: false,
    owner: { uid: OWNER_UID, name: "Dev" },
    pairingSecret: null,
  });
});

const as = (token: string, method = "GET"): RequestInit => ({
  method,
  headers: { Authorization: `Bearer ${token}` },
});

async function signUp(name: string, profile: string): Promise<string> {
  const reply = SignupReplySchema.parse(
    await (
      await app.request("/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      })
    ).json(),
  );
  if (!reply.ok) throw new Error(reply.error);
  await app.request("/me/profile", {
    ...as(reply.deviceToken, "PUT"),
    headers: { Authorization: `Bearer ${reply.deviceToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, profile }),
  });
  return reply.deviceToken;
}

async function notionOf(token: string) {
  const reply = AccountReplySchema.parse(await (await app.request("/me", as(token))).json());
  if (!reply.ok) throw new Error(reply.error);
  return reply.account.notion;
}

async function startConnect(token: string): Promise<string> {
  const reply = NotionConnectReplySchema.parse(
    await (await app.request("/me/notion/connect", as(token, "POST"))).json(),
  );
  if (!reply.ok) throw new Error(reply.error);
  return new URL(reply.url).searchParams.get("state") ?? "";
}

describe("a wearer's own Notion", () => {
  test("signing in moves the wearer's records to Notion, and no one else's", async () => {
    const ada = await signUp("Ada", "I build engines.");
    await signUp("Bo", "I sell engines.");
    expect(await notionOf(ada)).toEqual({ state: "disconnected" });

    const state = await startConnect(ada);
    const back = await app.request(`/notion/callback?state=${state}&code=${notion.code}`);
    expect([back.status, await back.text()]).toEqual([
      200,
      expect.stringContaining("Notion is connected"),
    ]);

    expect(await notionOf(ada)).toEqual({
      state: "connected",
      workspaceName: "Ada's Notion",
      profileUrl: notion.page("About me")?.url,
    });
    expect(await notionOf("tok_bo")).toEqual({ state: "disconnected" });
    expect(services.records("u_ada").pages).not.toBeNull();
    expect(services.records("u_bo").pages).toBeNull();

    const aboutMe = notion.page("About me");
    aboutMe?.children.push({ id: "typed_in_notion", type: "paragraph", text: "I also fly." });
    expect(await services.profile.wearerProfile("u_ada")).toEqual({
      name: "Ada",
      summary: "I build engines.\nI also fly.",
    });
    expect((await services.profile.wearerProfile("u_bo"))?.summary).toBe("I sell engines.");
  });

  test("a wearer who cancels in Notion, or comes back with a used link, is told so and stays disconnected", async () => {
    const ada = await signUp("Ada", "");
    const state = await startConnect(ada);

    const declined = await app.request(`/notion/callback?state=${state}&error=access_denied`);
    expect([declined.status, await declined.text()]).toEqual([
      400,
      expect.stringContaining("Notion was not connected"),
    ]);
    const made = await app.request(`/notion/callback?state=made_up&code=${notion.code}`);
    expect([made.status, await made.text()]).toEqual([
      400,
      expect.stringContaining("This link has expired"),
    ]);
    const refused = await app.request(`/notion/callback?state=${state}&code=wrong`);
    expect([refused.status, await refused.text()]).toEqual([
      502,
      expect.stringContaining("Could not finish connecting Notion"),
    ]);
    expect(await notionOf(ada)).toEqual({ state: "disconnected" });
  });

  test("disconnecting gives the records back to the relay, with the profile typed before", async () => {
    const ada = await signUp("Ada", "I build engines.");
    const state = await startConnect(ada);
    await app.request(`/notion/callback?state=${state}&code=${notion.code}`);

    const reply = AccountReplySchema.parse(
      await (await app.request("/me/notion", as(ada, "DELETE"))).json(),
    );
    expect(reply.ok && reply.account.notion).toEqual({ state: "disconnected" });
    expect(services.records("u_ada").pages).toBeNull();
    expect((await services.profile.wearerProfile("u_ada"))?.summary).toBe("I build engines.");
  });

  test("starting or ending a sign-in needs the wearer's token", async () => {
    for (const [path, method] of [
      ["/me/notion/connect", "POST"],
      ["/me/notion", "DELETE"],
    ] as const) {
      const res = await app.request(path, { method });
      expect([res.status, await res.json()]).toEqual([401, { ok: false, error: "unauthorized" }]);
    }
  });
});
