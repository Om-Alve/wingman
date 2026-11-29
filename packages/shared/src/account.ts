import { z } from "zod";

// A wearer's account on the relay, as the plugin's phone page reads and changes it over HTTP.
// Signing up makes the account and returns the device token that every other route takes as a
// bearer token, and that the glasses connect with.
export const ACCOUNT_ROUTES = {
  signup: "/signup",
  me: "/me",
  profile: "/me/profile",
  notion: "/me/notion",
  notionConnect: "/me/notion/connect",
  notionCallback: "/notion/callback",
  telegram: "/me/telegram",
  telegramConnect: "/me/telegram/connect",
  telegramWebhook: "/telegram/webhook",
} as const;

export const ACCOUNT_LIMITS = { nameChars: 60, profileChars: 6000 } as const;

const Name = z.string().trim().min(1).max(ACCOUNT_LIMITS.nameChars);

export const SignupRequestSchema = z.object({ name: Name });

// What the wearer typed about themselves. Briefs and cues read it until Notion is connected, and
// again if Notion is disconnected.
export const ProfileUpdateSchema = z.object({
  name: Name,
  profile: z.string().trim().max(ACCOUNT_LIMITS.profileChars),
});
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

// unavailable: this relay has no Notion sign-in set up. expired: Notion no longer accepts the
// connection, so the wearer has to connect again, and until then the typed profile is used.
const NotionStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unavailable") }),
  z.object({ state: z.literal("disconnected") }),
  z.object({ state: z.literal("expired") }),
  z.object({
    state: z.literal("connected"),
    workspaceName: z.string().nullable(),
    // The Notion page the profile is read from, for the wearer to open and edit.
    profileUrl: z.httpUrl(),
  }),
]);
export type NotionStatus = z.infer<typeof NotionStatusSchema>;

// unavailable: this relay has no Telegram bot that wearers can connect a chat to.
const TelegramStatusSchema = z.object({
  state: z.enum(["unavailable", "disconnected", "connected"]),
});
export type TelegramStatus = z.infer<typeof TelegramStatusSchema>;

const UsageKindSchema = z.enum(["briefs", "live_minutes"]);
export type UsageKind = z.infer<typeof UsageKindSchema>;

// What the wearer has used today of each daily allowance. A day runs from midnight UTC.
const UsageSchema = z.object({
  kind: UsageKindSchema,
  used: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof UsageSchema>;

const AccountSchema = z.object({
  name: z.string(),
  profile: z.string(),
  notion: NotionStatusSchema,
  telegram: TelegramStatusSchema,
  usage: z.array(UsageSchema),
  usageResetsAtIso: z.iso.datetime({ offset: true }),
});
export type Account = z.infer<typeof AccountSchema>;

const AccountErrorSchema = z.enum([
  "bad_request",
  "unauthorized",
  "notion_unavailable",
  "telegram_unavailable",
]);
export type AccountError = z.infer<typeof AccountErrorSchema>;

const Failed = z.object({ ok: z.literal(false), error: AccountErrorSchema });

export const SignupReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), deviceToken: z.string().min(1) }),
  Failed,
]);

// GET /me, PUT /me/profile, DELETE /me/notion, and DELETE /me/telegram all answer with the account as it now is.
export const AccountReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), account: AccountSchema }),
  Failed,
]);

// POST /me/notion/connect answers with the Notion page to open in a browser. Notion sends the
// browser back to the relay, not to the plugin, so the phone page reads GET /me again to see the
// connection.
export const NotionConnectReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), url: z.httpUrl() }),
  Failed,
]);

// POST /me/telegram/connect answers with a link that opens the relay's bot in Telegram. The wearer
// presses Start there, Telegram tells the relay, and the phone page reads GET /me again to see the
// connection.
export const TelegramConnectReplySchema = NotionConnectReplySchema;
