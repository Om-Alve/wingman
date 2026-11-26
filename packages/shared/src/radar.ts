import { z } from "zod";
import { ConversationSummarySchema, RECENT_CONVERSATIONS_MAX } from "./coach";
import { ContactDossierSchema } from "./contact";
import { IsoDateTimeSchema } from "./time";

export const RadarSnapshotSchema = z.object({
  nextUp: z.object({ startsAtIso: IsoDateTimeSchema, dossier: ContactDossierSchema }).nullable(),
  recent: z.array(ConversationSummarySchema).max(RECENT_CONVERSATIONS_MAX),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;
