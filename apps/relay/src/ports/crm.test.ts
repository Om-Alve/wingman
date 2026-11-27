import { describe, expect, test } from "vitest";
import { createFakeCrm } from "./crm";

describe("fake CRM", () => {
  test("savePerson numbers new people from person_1 and appends notes to an existing page", async () => {
    const crm = createFakeCrm();
    expect(
      await crm.savePerson({
        name: "Elena Volkova",
        company: "TonX",
        telegramHandle: "elena_tonx",
        note: "send her our deck",
      }),
    ).toEqual({ pageId: "person_1" });
    expect(await crm.savePerson({ name: "Maya Patel", company: "Even", note: "demo" })).toEqual({
      pageId: "person_2",
    });
    expect(
      await crm.savePerson({
        name: "Elena Volkova",
        company: "TonX Labs",
        telegramHandle: "elena_tonx",
        note: "coffee Thursday",
        existingPageId: "person_1",
      }),
    ).toEqual({ pageId: "person_1" });
    expect(crm.people).toEqual([
      {
        pageId: "person_1",
        name: "Elena Volkova",
        company: "TonX Labs",
        telegramHandle: "elena_tonx",
        notes: ["send her our deck", "coffee Thursday"],
        conversationPageIds: [],
      },
      {
        pageId: "person_2",
        name: "Maya Patel",
        company: "Even",
        notes: ["demo"],
        conversationPageIds: [],
      },
    ]);
  });

  test("savePerson with a page id the fake has not seen keeps that id", async () => {
    const crm = createFakeCrm();
    expect(
      await crm.savePerson({
        name: "Alex Chen",
        company: "Sequoia",
        note: "thanks",
        existingPageId: "notion_alex",
      }),
    ).toEqual({ pageId: "notion_alex" });
    expect(await crm.savePerson({ name: "Maya Patel", company: "Even", note: "hi" })).toEqual({
      pageId: "person_1",
    });
    expect(crm.people.map((person) => [person.pageId, person.notes])).toEqual([
      ["notion_alex", ["thanks"]],
      ["person_1", ["hi"]],
    ]);
  });
});
