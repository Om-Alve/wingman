import { describe, expect, test } from "vitest";
import type { ActionPlan } from "./index";
import { ActionPlanSchema, enabledItemIds, togglePlanItem } from "./index";

const followUp: ActionPlan = {
  id: "plan_1",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "tg",
      enabled: true,
      action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Great chat. Deck: https://x.y/deck" },
    },
    {
      id: "notion",
      enabled: true,
      action: {
        kind: "NOTION_SAVE_CONTACT",
        name: "Elena (TonX)",
        note: "Interested in G2 pilot",
      },
    },
    {
      id: "gcal",
      enabled: false,
      action: {
        kind: "GCAL_HOLD",
        title: "Coffee with Elena",
        startIso: "2026-11-27T11:00:00+04:00",
        endIso: "2026-11-27T11:30:00+04:00",
        free: true,
      },
    },
  ],
};

describe("togglePlanItem", () => {
  test("flips exactly the named item", () => {
    const toggled = togglePlanItem(followUp, "notion");
    expect(toggled.items.map((item) => [item.id, item.enabled])).toEqual([
      ["tg", true],
      ["notion", false],
      ["gcal", false],
    ]);
    expect(enabledItemIds(toggled)).toEqual(["tg"]);
  });

  test("toggling twice restores an equal plan", () => {
    expect(togglePlanItem(togglePlanItem(followUp, "gcal"), "gcal")).toEqual(followUp);
  });

  test("does not mutate the input plan", () => {
    const before = structuredClone(followUp);
    togglePlanItem(followUp, "tg");
    expect(followUp).toEqual(before);
  });

  test("an unknown id returns the same plan", () => {
    expect(togglePlanItem(followUp, "nope")).toBe(followUp);
  });
});

test("enabledItemIds lists enabled items in plan order", () => {
  expect(enabledItemIds(followUp)).toEqual(["tg", "notion"]);
});

test("ActionPlan requires at least one item", () => {
  expect(ActionPlanSchema.safeParse(followUp).success).toBe(true);
  expect(ActionPlanSchema.safeParse({ ...followUp, items: [] }).success).toBe(false);
});
