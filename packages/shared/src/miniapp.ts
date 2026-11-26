import { z } from "zod";
import { ConversationSummarySchema, DebriefSchema } from "./coach";
import { ContactDossierSchema, normalizeHandle } from "./contact";
import { IntroSummarySchema } from "./intro";
import { IsoDateTimeSchema } from "./time";

export const MINIAPP_PATHS = {
  app: "/miniapp/",
  api: "/miniapp/api",
  me: "/miniapp/api/me",
  pairingCode: "/miniapp/api/pairing-code",
  contacts: "/miniapp/api/contacts",
  contact: "/miniapp/api/contacts/:id",
  demoContacts: "/miniapp/api/demo-contacts",
  intros: "/miniapp/api/intros",
  conversations: "/miniapp/api/conversations",
  conversation: "/miniapp/api/conversations/:id",
  playbook: "/miniapp/api/playbook",
  profile: "/miniapp/api/profile",
} as const;

export function miniappContactPath(id: string): string {
  return MINIAPP_PATHS.contact.replace(":id", encodeURIComponent(id));
}

export function miniappConversationPath(id: string): string {
  return MINIAPP_PATHS.conversation.replace(":id", encodeURIComponent(id));
}

export const MINIAPP_AUTH_SCHEMES = { telegram: "tma", dev: "dev" } as const;

export const AdapterModeSchema = z.enum(["fake", "live"]);
export type AdapterMode = z.infer<typeof AdapterModeSchema>;

export const MeResponseSchema = z.object({
  ok: z.literal(true),
  user: z.object({
    uid: z.string(),
    name: z.string(),
    telegramHandle: z.string().optional(),
  }),
  adapters: z.record(z.string(), AdapterModeSchema),
  devices: z.object({
    count: z.number().int().nonnegative(),
    lastSeenAtIso: IsoDateTimeSchema.nullable(),
  }),
  botUsername: z.string().nullable(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const PairingCodeResponseSchema = z.object({
  ok: z.literal(true),
  code: z.string().regex(/^\d{6}$/),
  expiresAtIso: IsoDateTimeSchema,
});
export type PairingCodeResponse = z.infer<typeof PairingCodeResponseSchema>;

export const ContactsResponseSchema = z.object({
  ok: z.literal(true),
  contacts: z.array(ContactDossierSchema),
});
export type ContactsResponse = z.infer<typeof ContactsResponseSchema>;

const TELEGRAM_HANDLE_PATTERN = /^[A-Za-z0-9_]{5,32}$/;

const TOO_LONG = (max: number) => `Keep it to ${max} characters`;

export const NewContactInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(80, TOO_LONG(80)),
  company: z.string().trim().max(80, TOO_LONG(80)),
  role: z.string().trim().max(80, TOO_LONG(80)).optional(),
  telegramHandle: z
    .string()
    .regex(TELEGRAM_HANDLE_PATTERN, "Use 5 to 32 letters, digits, or underscores, without @")
    .optional(),
  email: z.email("Enter a valid email").optional(),
  note: z.string().trim().max(200, TOO_LONG(200)).optional(),
});
export type NewContactInput = z.infer<typeof NewContactInputSchema>;

export const ContactResponseSchema = z.object({
  ok: z.literal(true),
  contact: ContactDossierSchema,
});
export type ContactResponse = z.infer<typeof ContactResponseSchema>;

export const OkResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponseSchema>;

export const IntrosResponseSchema = z.object({
  ok: z.literal(true),
  intros: z.array(IntroSummarySchema),
});
export type IntrosResponse = z.infer<typeof IntrosResponseSchema>;

const NotionUrlSchema = z.url({ protocol: /^https?$/ }).nullable();

export const ConversationsResponseSchema = z.object({
  ok: z.literal(true),
  conversations: z.array(ConversationSummarySchema),
});
export type ConversationsResponse = z.infer<typeof ConversationsResponseSchema>;

export const ConversationDetailSchema = z.object({
  summary: ConversationSummarySchema,
  minutes: z.number().int().nonnegative(),
  debrief: DebriefSchema,
  notionUrl: NotionUrlSchema,
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

export const ConversationResponseSchema = z.object({
  ok: z.literal(true),
  conversation: ConversationDetailSchema,
});
export type ConversationResponse = z.infer<typeof ConversationResponseSchema>;

export const PlaybookLessonSchema = z.object({
  text: z.string().trim().min(1),
  atIso: IsoDateTimeSchema.nullable(),
});
export type PlaybookLesson = z.infer<typeof PlaybookLessonSchema>;

export const PlaybookResponseSchema = z.object({
  ok: z.literal(true),
  lessons: z.array(PlaybookLessonSchema),
  notionUrl: NotionUrlSchema,
});
export type PlaybookResponse = z.infer<typeof PlaybookResponseSchema>;

export const MiniappProfileSchema = z.object({
  name: z.string().trim().min(1),
  preview: z.string(),
  notionUrl: NotionUrlSchema,
});
export type MiniappProfile = z.infer<typeof MiniappProfileSchema>;

export const ProfileResponseSchema = z.object({
  ok: z.literal(true),
  profile: MiniappProfileSchema.nullable(),
});
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;

export const ApiErrorSchema = z.object({
  ok: z.literal(false),
  error: z.string().min(1),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

const RESERVED_TME_PATHS: ReadonlySet<string> = new Set([
  "addemoji",
  "addlist",
  "addstickers",
  "addtheme",
  "boost",
  "confirmphone",
  "contact",
  "giftcode",
  "invoice",
  "joinchat",
  "login",
  "proxy",
  "setlanguage",
  "share",
  "socks",
]);

const TME_LINK = /^(?:https?:\/\/)?(?:www\.)?t\.me\/([^/?#]*)\/*(?:[?#].*)?$/i;
const TG_RESOLVE = /^tg:\/\/resolve\?([^#]*)/i;

function handleCandidate(text: string): string | null {
  if (text.startsWith("@")) return text.slice(1);
  const link = TME_LINK.exec(text);
  if (link) return link[1] ?? null;
  const resolve = TG_RESOLVE.exec(text);
  if (resolve) {
    for (const [key, value] of new URLSearchParams(resolve[1])) {
      if (key.toLowerCase() === "domain") return value;
    }
  }
  return null;
}

export function parseTelegramHandle(text: string): string | null {
  const candidate = handleCandidate(text.trim());
  if (candidate === null || !TELEGRAM_HANDLE_PATTERN.test(candidate)) return null;
  const handle = normalizeHandle(candidate);
  return RESERVED_TME_PATHS.has(handle) ? null : handle;
}
