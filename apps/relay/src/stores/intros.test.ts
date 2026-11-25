import type { WarmIntroRequest } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { ALEX, ELENA, type FakeDeps, fakeDeps } from "../testing";
import { createIntroStore, type IntroStore } from "./intros";

const REQUESTER = "u_wearer";
const CONTEXT = "Both building on TON";

let db: Database;
let deps: FakeDeps;
let store: IntroStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-25T09:00:00.000Z", { ids: ["i_1", "i_2", "i_3", "i_4", "i_5", "i_6"] });
  store = createIntroStore(db, deps);
});

function draft(): WarmIntroRequest {
  return store.createDraft({
    requesterUid: REQUESTER,
    personA: ELENA,
    personB: ALEX,
    context: CONTEXT,
  });
}

function updatedAt(id: string): unknown {
  return db.prepare("SELECT updated_at FROM intros WHERE id = ?").get(id);
}

describe("intro store", () => {
  test("createDraft stores a DRAFT with the injected id and time", () => {
    const expected: WarmIntroRequest = {
      id: "i_1",
      requesterUid: REQUESTER,
      personA: ELENA,
      personB: ALEX,
      context: CONTEXT,
      status: "DRAFT",
      createdAt: "2026-11-25T09:00:00.000Z",
    };
    expect(draft()).toEqual(expected);
    expect(store.get("i_1")).toEqual(expected);
  });

  test("DRAFT, send, accept ends CONNECTED and stores each patch", () => {
    draft();

    deps.setNow("2026-11-25T09:05:00.000Z");
    const sent = store.apply("i_1", { type: "send" }, { telegramMessageId: 4242 });
    expect(sent).toEqual({
      ok: true,
      changed: true,
      intro: expect.objectContaining({ status: "PENDING_OPT_IN", telegramMessageId: 4242 }),
    });

    deps.setNow("2026-11-25T09:10:00.000Z");
    const accepted = store.apply("i_1", { type: "accept" }, { notionRowId: "notion_row_7" });
    expect(accepted).toEqual({
      ok: true,
      changed: true,
      intro: expect.objectContaining({
        status: "CONNECTED",
        telegramMessageId: 4242,
        notionRowId: "notion_row_7",
      }),
    });

    expect(store.get("i_1")).toEqual({
      id: "i_1",
      requesterUid: REQUESTER,
      personA: ELENA,
      personB: ALEX,
      context: CONTEXT,
      status: "CONNECTED",
      telegramMessageId: 4242,
      notionRowId: "notion_row_7",
      createdAt: "2026-11-25T09:00:00.000Z",
    });
    expect(updatedAt("i_1")).toEqual({ updated_at: "2026-11-25T09:10:00.000Z" });
  });

  test("a repeated accept is a no-op that leaves updated_at untouched", () => {
    draft();
    store.apply("i_1", { type: "send" });
    deps.setNow("2026-11-25T09:10:00.000Z");
    store.apply("i_1", { type: "accept" });

    deps.setNow("2026-11-25T11:00:00.000Z");
    const again = store.apply("i_1", { type: "accept" });
    expect(again).toEqual({
      ok: true,
      changed: false,
      intro: expect.objectContaining({ status: "CONNECTED" }),
    });
    expect(updatedAt("i_1")).toEqual({ updated_at: "2026-11-25T09:10:00.000Z" });
  });

  test("a no-op transition still writes a non-empty patch", () => {
    draft();
    store.apply("i_1", { type: "send" });
    store.apply("i_1", { type: "accept" });
    deps.setNow("2026-11-25T11:00:00.000Z");

    const again = store.apply("i_1", { type: "accept" }, { notionRowId: "notion_late" });
    expect(again).toEqual({
      ok: true,
      changed: false,
      intro: expect.objectContaining({ status: "CONNECTED", notionRowId: "notion_late" }),
    });
    expect(store.get("i_1")?.notionRowId).toBe("notion_late");
    expect(updatedAt("i_1")).toEqual({ updated_at: "2026-11-25T09:00:00.000Z" });
  });

  test("accept on a DRAFT is rejected and writes nothing, not even the patch", () => {
    const before = draft();
    deps.setNow("2026-11-25T10:00:00.000Z");
    expect(store.apply("i_1", { type: "accept" }, { notionRowId: "notion_row_7" })).toEqual({
      ok: false,
      reason: "not_sent",
    });
    expect(store.get("i_1")).toEqual(before);
    expect(updatedAt("i_1")).toEqual({ updated_at: "2026-11-25T09:00:00.000Z" });
  });

  test("an unknown id returns not_found", () => {
    expect(store.apply("i_missing", { type: "send" })).toEqual({ ok: false, reason: "not_found" });
    expect(store.get("i_missing")).toBeNull();
  });

  test("discardDraft deletes a DRAFT", () => {
    draft();
    expect(store.discardDraft("i_1")).toBe(true);
    expect(store.get("i_1")).toBeNull();
  });

  test("discardDraft refuses a PENDING_OPT_IN intro", () => {
    draft();
    store.apply("i_1", { type: "send" });
    expect(store.discardDraft("i_1")).toBe(false);
    expect(store.get("i_1")?.status).toBe("PENDING_OPT_IN");
  });

  test("countByRequester counts every intro of one requester whatever its status", () => {
    expect(store.countByRequester(REQUESTER)).toBe(0);
    draft();
    draft();
    store.apply("i_2", { type: "send" });
    store.createDraft({ requesterUid: "u_other", personA: ALEX, personB: ELENA, context: "x" });
    expect(store.countByRequester(REQUESTER)).toBe(2);
    expect(store.countByRequester("u_other")).toBe(1);
  });

  test("radarCounts lists pending newest first and counts connections since the day start", () => {
    const at = (iso: string) => deps.setNow(iso);
    const create = (context: string) =>
      store.createDraft({ requesterUid: REQUESTER, personA: ELENA, personB: ALEX, context });

    at("2026-11-24T20:00:00.000Z");
    create("connected yesterday");
    store.apply("i_1", { type: "send" });
    at("2026-11-24T23:59:59.999Z");
    store.apply("i_1", { type: "accept" });

    at("2026-11-24T21:00:00.000Z");
    create("connected at midnight");
    store.apply("i_2", { type: "send" });
    at("2026-11-25T00:00:00.000Z");
    store.apply("i_2", { type: "accept" });

    at("2026-11-24T22:00:00.000Z");
    create("pending since yesterday");
    store.apply("i_3", { type: "send" });

    at("2026-11-25T08:00:00.000Z");
    create("pending today");
    store.apply("i_4", { type: "send" });

    create("still a draft");
    store.createDraft({ requesterUid: "u_other", personA: ALEX, personB: ELENA, context: "x" });
    store.apply("i_6", { type: "send" });

    expect(store.radarCounts(REQUESTER, "2026-11-25T00:00:00.000Z")).toEqual({
      pending: [
        {
          id: "i_4",
          personAName: "Elena Volkova",
          personBName: "Alex Chen",
          context: "pending today",
          status: "PENDING_OPT_IN",
          updatedAt: "2026-11-25T08:00:00.000Z",
        },
        {
          id: "i_3",
          personAName: "Elena Volkova",
          personBName: "Alex Chen",
          context: "pending since yesterday",
          status: "PENDING_OPT_IN",
          updatedAt: "2026-11-24T22:00:00.000Z",
        },
      ],
      connectedToday: 1,
    });
    expect(store.radarCounts(REQUESTER, "2026-11-25T01:00:00+01:00").connectedToday).toBe(1);
    expect(store.radarCounts(REQUESTER, "2026-11-24T00:00:00.000Z").connectedToday).toBe(2);
  });
});

describe("intro store ordering", () => {
  const summary = (id: string, context: string, status: string, updatedAt: string) => ({
    id,
    personAName: "Elena Volkova",
    personBName: "Alex Chen",
    context,
    status,
    updatedAt,
  });

  function storeWithIds(ids: readonly string[]): IntroStore {
    deps = fakeDeps("2026-11-25T09:00:00.000Z", { ids });
    return createIntroStore(openDatabase(":memory:"), deps);
  }

  function sent(intros: IntroStore, context: string): void {
    const created = intros.createDraft({
      requesterUid: REQUESTER,
      personA: ELENA,
      personB: ALEX,
      context,
    });
    intros.apply(created.id, { type: "send" });
  }

  test("radarCounts breaks a tie on updated_at by id, whatever the insert order", () => {
    const intros = storeWithIds(["i_c", "i_a", "i_b"]);
    sent(intros, "third");
    sent(intros, "first");
    sent(intros, "second");
    expect(intros.radarCounts(REQUESTER, "2026-11-25T00:00:00.000Z").pending).toEqual([
      summary("i_a", "first", "PENDING_OPT_IN", "2026-11-25T09:00:00.000Z"),
      summary("i_b", "second", "PENDING_OPT_IN", "2026-11-25T09:00:00.000Z"),
      summary("i_c", "third", "PENDING_OPT_IN", "2026-11-25T09:00:00.000Z"),
    ]);
  });

  test("listByRequester returns every status newest first, ties by id, one requester only", () => {
    const intros = storeWithIds(["i_c", "i_a", "i_d", "i_x"]);
    sent(intros, "tied c");
    sent(intros, "tied a");
    deps.setNow("2026-11-25T09:30:00.000Z");
    intros.createDraft({
      requesterUid: REQUESTER,
      personA: ELENA,
      personB: ALEX,
      context: "draft",
    });
    intros.createDraft({ requesterUid: "u_other", personA: ELENA, personB: ALEX, context: "x" });
    deps.setNow("2026-11-25T10:00:00.000Z");
    intros.apply("i_c", { type: "accept" });
    expect(intros.listByRequester(REQUESTER)).toEqual([
      summary("i_c", "tied c", "CONNECTED", "2026-11-25T10:00:00.000Z"),
      summary("i_d", "draft", "DRAFT", "2026-11-25T09:30:00.000Z"),
      summary("i_a", "tied a", "PENDING_OPT_IN", "2026-11-25T09:00:00.000Z"),
    ]);
    expect(intros.listByRequester("u_nobody")).toEqual([]);
  });

  test("listByRequester breaks a tie on updated_at by id", () => {
    const intros = storeWithIds(["i_c", "i_a", "i_b"]);
    sent(intros, "third");
    sent(intros, "first");
    sent(intros, "second");
    expect(intros.listByRequester(REQUESTER).map((intro) => intro.id)).toEqual([
      "i_a",
      "i_b",
      "i_c",
    ]);
  });
});
