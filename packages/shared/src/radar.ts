import { z } from "zod";
import { ContactDossierSchema } from "./contact";
import { IntroSummarySchema } from "./intro";
import { IsoDateTimeSchema } from "./time";

export const RadarSnapshotSchema = z.object({
  nextUp: z.object({ startsAtIso: IsoDateTimeSchema, dossier: ContactDossierSchema }).nullable(),
  pendingIntros: z.array(IntroSummarySchema),
  connectedToday: z.number().int().nonnegative(),
});
export type RadarSnapshot = z.infer<typeof RadarSnapshotSchema>;
