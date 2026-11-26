import { z } from "zod";

export const IntentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("BRIEF"),
    person: z.string().trim().min(1),
    company: z.string().trim(),
    goal: z.string().trim(),
  }),
  z.object({ kind: z.literal("LOOKUP"), query: z.string() }),
  z.object({
    kind: z.literal("WARM_INTRO"),
    personA: z.string(),
    personB: z.string(),
    context: z.string(),
  }),
  z.object({ kind: z.literal("FOLLOW_UP"), person: z.string(), asks: z.array(z.string()) }),
  z.object({ kind: z.literal("UNKNOWN"), transcript: z.string() }),
]);
export type Intent = z.infer<typeof IntentSchema>;
