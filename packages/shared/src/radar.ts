import { z } from "zod";
import { type Brief, ConversationSummarySchema, RECENT_CONVERSATIONS_MAX } from "./coach";
import { ContactDossierSchema } from "./contact";
import { IsoDateTimeSchema } from "./time";

export const STAGED_BRIEFS_MAX = 5;

// A brief that is written and waiting, small enough to list without sending the brief itself.
export const StagedBriefSchema = z.object({
  briefId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  company: z.string().trim(),
  headline: z.string().trim().min(1),
  goal: z.string().trim(),
  createdAt: IsoDateTimeSchema,
});
export type StagedBrief = z.infer<typeof StagedBriefSchema>;

export const RadarSnapshotSchema = z.object({
  nextUp: z.object({ startsAtIso: IsoDateTimeSchema, dossier: ContactDossierSchema }).nullable(),
  recent: z.array(ConversationSummarySchema).max(RECENT_CONVERSATIONS_MAX),
  // Newest first. A relay or a cached radar from before staging has none.
  staged: z.array(StagedBriefSchema).max(STAGED_BRIEFS_MAX).default([]),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;

export function stagedBrief({ id, person, goal, createdAt }: Brief): StagedBrief {
  return {
    briefId: id,
    name: person.name,
    company: person.company,
    headline: person.headline,
    goal,
    createdAt,
  };
}

// What the wearer checks before walking over: the person the research actually found.
export function identityLine({ name, headline }: Pick<StagedBrief, "name" | "headline">): string {
  return `${name} \u2014 ${headline}`;
}
