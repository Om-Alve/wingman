import { ACCOUNT_ROUTES } from "@wingman/shared";
import { z } from "zod";
import type { Fetch } from "../ports/fetch";
import { NOTION_API_URL } from "../ports/notion-api";

// The public integration wearers sign in to, from the Notion developer portal. publicUrl is this
// relay's own origin, which Notion sends the browser back to.
export type NotionOAuthConfig = { clientId: string; clientSecret: string; publicUrl: string };

export type NotionTokens = { accessToken: string; refreshToken: string | null };

export type NotionGrant = NotionTokens & { workspaceName: string | null };

export const redirectUri = ({ publicUrl }: NotionOAuthConfig) =>
  `${publicUrl}${ACCOUNT_ROUTES.notionCallback}`;

export function authorizeUrl(config: NotionOAuthConfig, state: string): string {
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri(config),
    response_type: "code",
    owner: "user",
    state,
  });
  return `${NOTION_API_URL}/oauth/authorize?${query.toString()}`;
}

const GrantSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  workspace_name: z.string().nullish(),
});

const OAuthErrorSchema = z.object({ error: z.string().regex(/^[a-z_]{1,64}$/) });

function post(config: NotionOAuthConfig, path: string, body: object, fetchImpl: Fetch) {
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  return fetchImpl(`${NOTION_API_URL}${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error("Notion: request failed");
  });
}

async function grantFrom(response: Response): Promise<NotionGrant> {
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = OAuthErrorSchema.safeParse(json);
    throw new Error(`Notion: ${response.status}${error.success ? ` ${error.data.error}` : ""}`);
  }
  const grant = GrantSchema.safeParse(json);
  if (!grant.success) throw new Error("Notion: 200 with an unexpected token");
  return {
    accessToken: grant.data.access_token,
    refreshToken: grant.data.refresh_token ?? null,
    workspaceName: grant.data.workspace_name ?? null,
  };
}

export async function exchangeCode(
  config: NotionOAuthConfig,
  code: string,
  fetchImpl: Fetch,
): Promise<NotionGrant> {
  const body = { grant_type: "authorization_code", code, redirect_uri: redirectUri(config) };
  return grantFrom(await post(config, "/oauth/token", body, fetchImpl));
}

// Null when Notion refuses the refresh token, which means the wearer has to sign in again. Any
// other failure throws, so a Notion outage does not end a connection.
export async function refreshTokens(
  config: NotionOAuthConfig,
  refreshToken: string,
  fetchImpl: Fetch,
): Promise<NotionTokens | null> {
  const body = { grant_type: "refresh_token", refresh_token: refreshToken };
  const response = await post(config, "/oauth/token", body, fetchImpl);
  if (response.status === 400 || response.status === 401) return null;
  const { accessToken, refreshToken: next } = await grantFrom(response);
  return { accessToken, refreshToken: next ?? refreshToken };
}

// Best effort: the connection is forgotten here whether or not Notion hears of it.
export async function revokeToken(
  config: NotionOAuthConfig,
  token: string,
  fetchImpl: Fetch,
): Promise<void> {
  await post(config, "/oauth/revoke", { token }, fetchImpl).catch(() => undefined);
}
