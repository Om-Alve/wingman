import { describe, expect, test } from "vitest";
import { createFakeCrm } from "./crm";

const ROW_INPUT = {
  personAName: "Elena Volkova",
  personBName: "Alex Chen",
  context: "G2 distribution",
  status: "PENDING_OPT_IN",
} as const;

describe("fake CRM", () => {
  test("logIntro numbers rows from row_1 and setIntroStatus updates one row", async () => {
    const crm = createFakeCrm();
    expect(await crm.logIntro({ introId: "i_1", ...ROW_INPUT })).toEqual({ rowId: "row_1" });
    expect(await crm.logIntro({ introId: "i_2", ...ROW_INPUT })).toEqual({ rowId: "row_2" });
    await crm.setIntroStatus({ rowId: "row_2", status: "CONNECTED" });
    expect(crm.rows).toEqual([
      { rowId: "row_1", introId: "i_1", ...ROW_INPUT },
      { rowId: "row_2", introId: "i_2", ...ROW_INPUT, status: "CONNECTED" },
    ]);
  });

  test("setIntroStatus on an unknown row throws", async () => {
    await expect(
      createFakeCrm().setIntroStatus({ rowId: "row_9", status: "DECLINED" }),
    ).rejects.toThrow("No CRM row row_9");
  });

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
      },
      { pageId: "person_2", name: "Maya Patel", company: "Even", notes: ["demo"] },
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
