import { z } from "zod";
import { ContactDossierSchema } from "./contact";
import { IsoDateTimeSchema } from "./time";

export const IntroStatusSchema = z.enum(["DRAFT", "PENDING_OPT_IN", "CONNECTED", "DECLINED"]);
export type IntroStatus = z.infer<typeof IntroStatusSchema>;

export const IntroEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send") }),
  z.object({ type: z.literal("accept") }),
  z.object({ type: z.literal("decline") }),
]);
export type IntroEvent = z.infer<typeof IntroEventSchema>;

export type IntroRejection = "not_sent" | "already_resolved" | "already_sent";

export type IntroTransition =
  | { readonly ok: true; readonly status: IntroStatus; readonly changed: boolean }
  | { readonly ok: false; readonly reason: IntroRejection };

const moveTo = (status: IntroStatus): IntroTransition => ({ ok: true, status, changed: true });
const stayAt = (status: IntroStatus): IntroTransition => ({ ok: true, status, changed: false });
const reject = (reason: IntroRejection): IntroTransition => ({ ok: false, reason });

// Telegram can redeliver a callback, so repeating the resolving event is an idempotent no-op.
const INTRO_TRANSITIONS: Readonly<
  Record<IntroStatus, Readonly<Record<IntroEvent["type"], IntroTransition>>>
> = {
  DRAFT: {
    send: moveTo("PENDING_OPT_IN"),
    accept: reject("not_sent"),
    decline: reject("not_sent"),
  },
  PENDING_OPT_IN: {
    send: reject("already_sent"),
    accept: moveTo("CONNECTED"),
    decline: moveTo("DECLINED"),
  },
  CONNECTED: {
    send: reject("already_resolved"),
    accept: stayAt("CONNECTED"),
    decline: reject("already_resolved"),
  },
  DECLINED: {
    send: reject("already_resolved"),
    accept: reject("already_resolved"),
    decline: stayAt("DECLINED"),
  },
};

export function transitionIntro(status: IntroStatus, event: IntroEvent): IntroTransition {
  return INTRO_TRANSITIONS[status][event.type];
}

export const WarmIntroRequestSchema = z.object({
  id: z.string(),
  requesterUid: z.string(),
  personA: ContactDossierSchema,
  personB: ContactDossierSchema,
  context: z.string(),
  status: IntroStatusSchema,
  telegramMessageId: z.number().int().optional(),
  notionRowId: z.string().optional(),
  createdAt: IsoDateTimeSchema,
});
export type WarmIntroRequest = z.infer<typeof WarmIntroRequestSchema>;

export const IntroSummarySchema = z.object({
  id: z.string(),
  personAName: z.string(),
  personBName: z.string(),
  context: z.string(),
  status: IntroStatusSchema,
  updatedAt: IsoDateTimeSchema,
});
export type IntroSummary = z.infer<typeof IntroSummarySchema>;

export function summarizeIntro(req: WarmIntroRequest, updatedAt: string): IntroSummary {
  return {
    id: req.id,
    personAName: req.personA.name,
    personBName: req.personB.name,
    context: req.context,
    status: req.status,
    updatedAt,
  };
}
