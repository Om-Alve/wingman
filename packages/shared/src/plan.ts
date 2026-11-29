import { z } from "zod";

const Text = z.string().trim().min(1);

export const PlannedActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("NOTION_SAVE_CONVERSATION"), title: Text }),
  z.object({ kind: z.literal("NOTION_UPDATE_PERSON"), name: Text }),
  z.object({ kind: z.literal("NOTION_ADD_LESSONS"), lessons: z.array(Text).min(1) }),
  z.object({ kind: z.literal("TELEGRAM_SEND_DEBRIEF") }),
]);
export type PlannedAction = z.infer<typeof PlannedActionSchema>;

const PlanItemSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
  action: PlannedActionSchema,
});
export type PlanItem = z.infer<typeof PlanItemSchema>;

export const ActionPlanSchema = z.object({
  id: z.string(),
  kind: z.literal("DEBRIEF"),
  title: z.string(),
  items: z.array(PlanItemSchema).min(1),
});
export type ActionPlan = z.infer<typeof ActionPlanSchema>;

export function togglePlanItem(plan: ActionPlan, itemId: string): ActionPlan {
  if (!plan.items.some((item) => item.id === itemId)) return plan;
  return {
    ...plan,
    items: plan.items.map((item) =>
      item.id === itemId ? { ...item, enabled: !item.enabled } : item,
    ),
  };
}

export function enabledItemIds(plan: ActionPlan): string[] {
  return plan.items.filter((item) => item.enabled).map((item) => item.id);
}
