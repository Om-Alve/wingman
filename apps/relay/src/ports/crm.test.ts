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
});
