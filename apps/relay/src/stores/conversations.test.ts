import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import {
  type ConversationRecord,
  type ConversationStore,
  createConversationStore,
} from "./conversations";

const record = (id: string, atIso: string, uid = "u1"): ConversationRecord => ({
  conversationId: id,
  uid,
  personName: "Tim Cook",
  company: "Apple",
  goal: "an internship",
  outcome: "progress",
  atIso,
});

let store: ConversationStore;

beforeEach(() => {
  store = createConversationStore(openDatabase(":memory:"));
});

describe("conversation store", () => {
  test("a saved conversation reads back as its summary", () => {
    store.save(record("conv-1", "2026-11-26T09:00:00.000Z"));
    expect(store.recent("u1")).toEqual([
      {
        conversationId: "conv-1",
        personName: "Tim Cook",
        company: "Apple",
        goal: "an internship",
        outcome: "progress",
        atIso: "2026-11-26T09:00:00.000Z",
      },
    ]);
  });

  test("recent keeps the newest five, newest first", () => {
    for (let day = 20; day <= 26; day++)
      store.save(record(`conv-${day}`, `2026-11-${day}T09:00:00.000Z`));
    expect(store.recent("u1").map((summary) => summary.conversationId)).toEqual([
      "conv-26",
      "conv-25",
      "conv-24",
      "conv-23",
      "conv-22",
    ]);
  });

  test("another user sees nothing", () => {
    store.save(record("conv-1", "2026-11-26T09:00:00.000Z"));
    expect(store.recent("u2")).toEqual([]);
  });
});
