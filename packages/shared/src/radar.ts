import { z } from "zod";
import { ConversationSummarySchema, RECENT_CONVERSATIONS_MAX } from "./coach";
import { ContactDossierSchema } from "./contact";
import { IntroSummarySchema } from "./intro";
import { IsoDateTimeSchema } from "./time";

export const RadarSnapshotSchema = z.object({
  nextUp: z.object({ startsAtIso: IsoDateTimeSchema, dossier: ContactDossierSchema }).nullable(),
  pendingIntros: z.array(IntroSummarySchema),
  connectedToday: z.number().int().nonnegative(),
  recent: z.array(ConversationSummarySchema).max(RECENT_CONVERSATIONS_MAX),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;
