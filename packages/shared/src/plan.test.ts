import { describe, expect, test } from "vitest";
import type { ActionPlan, PlannedAction } from "./index";
import { ActionPlanSchema, enabledItemIds, PlannedActionSchema, togglePlanItem } from "./index";

const debrief: ActionPlan = {
  id: "plan_1",
  kind: "DEBRIEF",
  title: "Debrief: Elena",
  items: [
    {
      id: "conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova - a Demo Day slot" },
    },
    {
      id: "person",
      enabled: true,
      action: { kind: "NOTION_UPDATE_PERSON", name: "Elena Volkova" },
    },
    {
      id: "lessons",
      enabled: false,
      action: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
    },
  ],
};

describe("togglePlanItem", () => {
  test("flips exactly the named item", () => {
    const toggled = togglePlanItem(debrief, "person");
    expect(toggled.items.map((item) => [item.id, item.enabled])).toEqual([
      ["conversation", true],
      ["person", false],
      ["lessons", false],
    ]);
    expect(enabledItemIds(toggled)).toEqual(["conversation"]);
  });

  test("toggling twice restores an equal plan", () => {
    expect(togglePlanItem(togglePlanItem(debrief, "lessons"), "lessons")).toEqual(debrief);
  });

  test("does not mutate the input plan", () => {
    const before = structuredClone(debrief);
    togglePlanItem(debrief, "conversation");
    expect(debrief).toEqual(before);
  });

  test("an unknown id returns the same plan", () => {
    expect(togglePlanItem(debrief, "nope")).toBe(debrief);
  });
});

test("enabledItemIds lists enabled items in plan order", () => {
  expect(enabledItemIds(debrief)).toEqual(["conversation", "person"]);
});

test("ActionPlan requires at least one item", () => {
  expect(ActionPlanSchema.safeParse(debrief).success).toBe(true);
  expect(ActionPlanSchema.safeParse({ ...debrief, items: [] }).success).toBe(false);
});

type ByKind<U extends { kind: string }> = { [K in U["kind"]]: Extract<U, { kind: K }> };

const coachActions: Omit<ByKind<PlannedAction>, "NOTION_SAVE_CONTACT" | "GCAL_HOLD"> = {
  NOTION_SAVE_CONVERSATION: {
    kind: "NOTION_SAVE_CONVERSATION",
    title: "Elena Volkova, Demo Day slot",
  },
  NOTION_UPDATE_PERSON: { kind: "NOTION_UPDATE_PERSON", name: "Elena Volkova" },
  NOTION_ADD_LESSONS: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
  GMAIL_DRAFT: { kind: "GMAIL_DRAFT", to: "", subject: "Traction numbers", body: "Hi Elena," },
};

describe("coach plan actions", () => {
  test.each(Object.values(coachActions))("$kind parses", (action) => {
    expect(PlannedActionSchema.parse(action)).toEqual(action);
  });

  const invalid: Array<[string, unknown]> = [
    ["conversation without title", { kind: "NOTION_SAVE_CONVERSATION", title: " " }],
    ["person without name", { kind: "NOTION_UPDATE_PERSON", name: "" }],
    ["no lessons", { kind: "NOTION_ADD_LESSONS", lessons: [] }],
    ["blank lesson", { kind: "NOTION_ADD_LESSONS", lessons: [" "] }],
    ["draft without subject", { kind: "GMAIL_DRAFT", to: "e@x.y", subject: "", body: "Hi" }],
    ["draft without body", { kind: "GMAIL_DRAFT", to: "e@x.y", subject: "Hi", body: "" }],
  ];

  test.each(invalid)("rejects %s", (_label, value) => {
    expect(PlannedActionSchema.safeParse(value).success).toBe(false);
  });

  test("a DEBRIEF plan holds the coach actions", () => {
    const plan: ActionPlan = {
      id: "plan_debrief",
      kind: "DEBRIEF",
      title: "Debrief with Elena",
      items: Object.values(coachActions).map((action, index) => ({
        id: `item_${index}`,
        enabled: true,
        action,
      })),
    };
    expect(ActionPlanSchema.parse(plan)).toEqual(plan);
    expect(ActionPlanSchema.safeParse({ ...plan, kind: "RECAP" }).success).toBe(false);
  });
});
