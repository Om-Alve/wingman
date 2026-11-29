import {
  ACCOUNT_LIMITS,
  ACCOUNT_ROUTES,
  type Account,
  type AccountError,
  AccountReplySchema,
  NotionConnectReplySchema,
  type ProfileUpdate,
  ProfileUpdateSchema,
  SignupReplySchema,
  SignupRequestSchema,
  TelegramConnectReplySchema,
} from "@wingman/shared";
import type { z } from "zod";
import { type FetchLike, normalizeRelayUrl, type Pairing } from "../pairing/pairing";

// signedOut: the relay no longer knows this phone, so the page asks for a name again.
export type AccountFailure = { ok: false; signedOut: boolean; message: string };
export type SignUpResult = ({ ok: true } & Pairing) | AccountFailure;
export type AccountResult = { ok: true; account: Account } | AccountFailure;
export type ConnectResult = { ok: true; url: string } | AccountFailure;

export const SIGNED_OUT_MESSAGE =
  "This phone is no longer signed in. Tap Get started to start again.";

const ERRORS: Record<AccountError, string> = {
  bad_request: "Wingman did not accept that. Check what you typed and try again.",
  unauthorized: SIGNED_OUT_MESSAGE,
  notion_unavailable: "Notion cannot be connected right now.",
  telegram_unavailable: "Telegram cannot be connected right now.",
};

const NAME_NEEDED = `Enter your name, up to ${ACCOUNT_LIMITS.nameChars} characters.`;
const PROFILE_TOO_LONG = `Keep About you under ${ACCOUNT_LIMITS.profileChars} characters.`;

const failed = (message: string): AccountFailure => ({ ok: false, signedOut: false, message });

type Reply<T> = ({ ok: true } & T) | { ok: false; error: AccountError };

async function call<T>(
  base: string,
  route: string,
  init: RequestInit,
  schema: z.ZodType<Reply<T>>,
  fetchImpl: FetchLike,
): Promise<({ ok: true } & T) | AccountFailure> {
  const response = await fetchImpl(`${base}${route}`, init).catch(() => null);
  if (response === null) return failed(`Cannot reach Wingman at ${base}.`);
  const reply = schema.safeParse(await response.json().catch(() => undefined));
  if (!reply.success) return failed(`Unexpected reply from Wingman (HTTP ${response.status}).`);
  if (reply.data.ok) return reply.data;
  const { error } = reply.data;
  return { ok: false, signedOut: error === "unauthorized", message: ERRORS[error] };
}

const JSON_BODY = { "content-type": "application/json" };

function asWearer(pairing: Pairing, method: string, body?: unknown): RequestInit {
  const authorization = `Bearer ${pairing.deviceToken}`;
  return body === undefined
    ? { method, headers: { authorization } }
    : { method, headers: { authorization, ...JSON_BODY }, body: JSON.stringify(body) };
}

export async function signUp(
  relayUrl: string,
  name: string,
  fetchImpl: FetchLike,
): Promise<SignUpResult> {
  const base = normalizeRelayUrl(relayUrl);
  if (base === null) return failed(`This build's Wingman address is not a URL: ${relayUrl}`);
  const request = SignupRequestSchema.safeParse({ name });
  if (!request.success) return failed(NAME_NEEDED);
  const reply = await call(
    base,
    ACCOUNT_ROUTES.signup,
    { method: "POST", headers: JSON_BODY, body: JSON.stringify(request.data) },
    SignupReplySchema,
    fetchImpl,
  );
  return reply.ok ? { ok: true, relayUrl: base, deviceToken: reply.deviceToken } : reply;
}

function account(
  pairing: Pairing,
  route: string,
  init: RequestInit,
  fetchImpl: FetchLike,
): Promise<AccountResult> {
  return call(pairing.relayUrl, route, init, AccountReplySchema, fetchImpl);
}

export const loadAccount = (pairing: Pairing, fetchImpl: FetchLike): Promise<AccountResult> =>
  account(pairing, ACCOUNT_ROUTES.me, asWearer(pairing, "GET"), fetchImpl);

export async function saveProfile(
  pairing: Pairing,
  update: ProfileUpdate,
  fetchImpl: FetchLike,
): Promise<AccountResult> {
  const request = ProfileUpdateSchema.safeParse(update);
  if (!request.success) {
    const nameWrong = request.error.issues.some((issue) => issue.path[0] === "name");
    return failed(nameWrong ? NAME_NEEDED : PROFILE_TOO_LONG);
  }
  const init = asWearer(pairing, "PUT", request.data);
  return account(pairing, ACCOUNT_ROUTES.profile, init, fetchImpl);
}

export const startNotionConnect = (
  pairing: Pairing,
  fetchImpl: FetchLike,
): Promise<ConnectResult> =>
  call(
    pairing.relayUrl,
    ACCOUNT_ROUTES.notionConnect,
    asWearer(pairing, "POST"),
    NotionConnectReplySchema,
    fetchImpl,
  );

export const disconnectNotion = (pairing: Pairing, fetchImpl: FetchLike): Promise<AccountResult> =>
  account(pairing, ACCOUNT_ROUTES.notion, asWearer(pairing, "DELETE"), fetchImpl);

export const startTelegramConnect = (
  pairing: Pairing,
  fetchImpl: FetchLike,
): Promise<ConnectResult> =>
  call(
    pairing.relayUrl,
    ACCOUNT_ROUTES.telegramConnect,
    asWearer(pairing, "POST"),
    TelegramConnectReplySchema,
    fetchImpl,
  );

export const disconnectTelegram = (
  pairing: Pairing,
  fetchImpl: FetchLike,
): Promise<AccountResult> =>
  account(pairing, ACCOUNT_ROUTES.telegram, asWearer(pairing, "DELETE"), fetchImpl);
