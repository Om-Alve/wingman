import { describe, expect, test } from "vitest";
import type { ActionPlan, PlannedAction } from "./index";
import { ActionPlanSchema, enabledItemIds, PlannedActionSchema, togglePlanItem } from "./index";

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

type ByKind<U extends { kind: string }> = { [K in U["kind"]]: Extract<U, { kind: K }> };

const coachActions: Omit<
  ByKind<PlannedAction>,
  "TG_OPT_IN" | "TG_MESSAGE" | "NOTION_LOG_INTRO" | "NOTION_SAVE_CONTACT" | "GCAL_HOLD"
> = {
  NOTION_SAVE_CONVERSATION: {
    kind: "NOTION_SAVE_CONVERSATION",
    title: "Elena Volkova, Demo Day slot",
  },
  NOTION_UPDATE_PERSON: { kind: "NOTION_UPDATE_PERSON", name: "Elena Volkova" },
  NOTION_ADD_LESSONS: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
  TG_SELF_MESSAGE: { kind: "TG_SELF_MESSAGE", text: "Recap: progress with Elena" },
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
    ["empty self message", { kind: "TG_SELF_MESSAGE", text: "" }],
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
