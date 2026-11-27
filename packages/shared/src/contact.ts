import { z } from "zod";

export const ContactSourceSchema = z.enum(["notion", "gmail", "calendar"]);
export type ContactSource = z.infer<typeof ContactSourceSchema>;

export const ContactDossierSchema = z.object({
  id: z.string(),
  name: z.string(),
  company: z.string(),
  role: z.string().optional(),
  note: z.string().optional(),
  lastTouchpoint: z.string(),
  mutuals: z.array(z.string()),
  hooks: z.array(z.string()),
  touchpoints: z.array(z.string()),
  sources: z.array(ContactSourceSchema),
});
export type ContactDossier = z.infer<typeof ContactDossierSchema>;
