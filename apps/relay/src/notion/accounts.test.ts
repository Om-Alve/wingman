import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { createProfileStore, type ProfileStore } from "../stores/profiles";
import { type FakeDeps, fakeDeps } from "../testing";
import { createNotionAccounts, type NotionAccounts } from "./accounts";
import { createConnectionStore } from "./connections";
import { createFakeNotion, type FakeNotion } from "./fake-notion";
import { createSealer } from "./seal";

const OAUTH = { clientId: "client", clientSecret: "secret", publicUrl: "https://relay.example" };

let db: Database;
let deps: FakeDeps;
let notion: FakeNotion;
let profiles: ProfileStore;
let accounts: NotionAccounts;

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-29T10:00:00.000Z", {
    ids: ["u_ada"],
    tokens: ["tok_ada", "state_1", "state_2", "state_3"],
  });
  createPairing(db, deps).signUp("Ada");
  profiles = createProfileStore(db);
  profiles.save("u_ada", { name: "Ada Lovelace", profile: "I build engines." });
  notion = createFakeNotion();
  accounts = createNotionAccounts({
    oauth: OAUTH,
    store: createConnectionStore(db, { ...deps, sealer: createSealer(Buffer.alloc(32, 1)) }),
    profiles,
    fetchImpl: notion.fetchImpl,
    now: deps.now,
  });
});

const stateOf = (url: string) => new URL(url).searchParams.get("state") ?? "";

async function connect() {
  return accounts.finish(stateOf(accounts.connectUrl("u_ada")), notion.code);
}

const tokenRequests = () => notion.calls.filter((call) => call.path === "/oauth/token").length;

describe("notion accounts", () => {
  test("the sign-in link goes to Notion with this relay's callback and a one-time state", () => {
    const url = new URL(accounts.connectUrl("u_ada"));
    expect(`${url.origin}${url.pathname}`).toBe("https://api.notion.com/v1/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client",
      redirect_uri: "https://relay.example/notion/callback",
      response_type: "code",
      owner: "user",
      state: "state_1",
    });
  });

  test("before a sign-in the wearer is disconnected and the relay keeps their records", () => {
    expect(accounts.status("u_ada")).toEqual({ state: "disconnected" });
    expect(accounts.records("u_ada")).toBeNull();
  });

  test("a finished sign-in connects the wearer, and their profile and playbook are read from Notion", async () => {
    expect(await connect()).toBe("connected");
    expect(accounts.status("u_ada")).toEqual({
      state: "connected",
      workspaceName: "Ada's Notion",
      profileUrl: notion.page("About me")?.url,
    });
    const records = accounts.records("u_ada");
    expect(await records?.profile.wearerProfile("u_ada")).toEqual({
      name: "Ada Lovelace",
      summary: "I build engines.",
    });
    await records?.lessons.addLessons({
      lessons: ["Ask early."],
      dateIso: "2026-11-29",
      about: "Tim Cook",
    });
    records?.profile.invalidatePlaybook("u_ada");
    expect(await records?.profile.playbook("u_ada")).toEqual(["Nov 29 (Tim Cook): Ask early."]);
    expect(records?.pages).not.toBeNull();
  });

  test("a state that is unknown, or used already, connects nothing", async () => {
    const state = stateOf(accounts.connectUrl("u_ada"));
    expect(await accounts.finish("made_up", notion.code)).toBe("stale_link");
    expect(await accounts.finish(state, notion.code)).toBe("connected");
    expect(await accounts.finish(state, notion.code)).toBe("stale_link");
  });

  test("a code Notion refuses fails the sign-in and leaves the wearer disconnected", async () => {
    const state = stateOf(accounts.connectUrl("u_ada"));
    expect(await accounts.finish(state, "wrong_code")).toBe("failed");
    expect(accounts.status("u_ada")).toEqual({ state: "disconnected" });
  });

  test("an access token Notion stops accepting is renewed once for requests refused together", async () => {
    await connect();
    const records = accounts.records("u_ada");
    notion.expireAccessTokens();
    const before = tokenRequests();

    const [profile, playbook] = await Promise.all([
      records?.profile.wearerProfile("u_ada"),
      records?.profile.playbook("u_ada"),
    ]);
    expect(profile?.summary).toBe("I build engines.");
    expect(playbook).toEqual([]);
    expect(tokenRequests() - before).toBe(1);
    expect(accounts.status("u_ada").state).toBe("connected");
  });

  test("when Notion refuses the refresh too, the connection is expired and the relay keeps the records again", async () => {
    await connect();
    const records = accounts.records("u_ada");
    notion.revokeAll();

    await expect(records?.profile.playbook("u_ada")).rejects.toThrow("Notion: 401");
    expect(accounts.status("u_ada")).toEqual({ state: "expired" });
    expect(accounts.records("u_ada")).toBeNull();

    expect(await connect()).toBe("connected");
    expect(accounts.status("u_ada").state).toBe("connected");
  });

  test("disconnecting forgets the connection and tells Notion to drop the token", async () => {
    await connect();
    await accounts.disconnect("u_ada");
    expect(accounts.status("u_ada")).toEqual({ state: "disconnected" });
    expect(accounts.records("u_ada")).toBeNull();
    expect(notion.revoked).toEqual(["at_1"]);
  });

  test("a changed name is the name the Notion profile is read under once it is forgotten", async () => {
    await connect();
    await accounts.records("u_ada")?.profile.wearerProfile("u_ada");
    profiles.save("u_ada", { name: "Countess Ada", profile: "I build engines." });
    accounts.forget("u_ada");
    expect((await accounts.records("u_ada")?.profile.wearerProfile("u_ada"))?.name).toBe(
      "Countess Ada",
    );
  });
});
