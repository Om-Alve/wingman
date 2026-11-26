import {
  ApiErrorSchema,
  type ContactResponse,
  ContactResponseSchema,
  type ContactsResponse,
  ContactsResponseSchema,
  type ConversationResponse,
  ConversationResponseSchema,
  type ConversationsResponse,
  ConversationsResponseSchema,
  type MeResponse,
  MeResponseSchema,
  MINIAPP_AUTH_SCHEMES,
  MINIAPP_PATHS,
  miniappContactPath,
  miniappConversationPath,
  type NewContactInput,
  type OkResponse,
  OkResponseSchema,
  type PairingCodeResponse,
  PairingCodeResponseSchema,
  type PlaybookResponse,
  PlaybookResponseSchema,
  type ProfileResponse,
  ProfileResponseSchema,
} from "@backchannel/shared";
import type { z } from "zod";

export type ApiFailure = { ok: false; error: string; status: number };

export type ApiResult<T extends { ok: true }> = T | ApiFailure;

export type Api = {
  me(): Promise<ApiResult<MeResponse>>;
  createPairingCode(): Promise<ApiResult<PairingCodeResponse>>;
  listContacts(): Promise<ApiResult<ContactsResponse>>;
  addContact(input: NewContactInput): Promise<ApiResult<ContactResponse>>;
  deleteContact(id: string): Promise<ApiResult<OkResponse>>;
  loadDemoContacts(): Promise<ApiResult<ContactsResponse>>;
  listConversations(): Promise<ApiResult<ConversationsResponse>>;
  getConversation(id: string): Promise<ApiResult<ConversationResponse>>;
  getPlaybook(): Promise<ApiResult<PlaybookResponse>>;
  getProfile(): Promise<ApiResult<ProfileResponse>>;
};

export type ApiOptions = {
  baseUrl: string;
  authHeader: string;
  fetchImpl: typeof fetch;
};

export type AuthSource = { initData: string; isDev: boolean; devName: string };

export function authHeaderFor({ initData, isDev, devName }: AuthSource): string | null {
  if (initData) return `${MINIAPP_AUTH_SCHEMES.telegram} ${initData}`;
  if (isDev) return `${MINIAPP_AUTH_SCHEMES.dev} ${devName}`;
  return null;
}

const STATUS_ERRORS: Readonly<Record<number, string>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
};

const NETWORK_FAILURE: ApiFailure = { ok: false, error: "network", status: 0 };

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => undefined);
}

export function createApi({ baseUrl, authHeader, fetchImpl }: ApiOptions): Api {
  async function call<T extends { ok: true }>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { Authorization: authHeader };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      return NETWORK_FAILURE;
    }
    const json = await readJson(response);
    const status = response.status;
    if (!response.ok) {
      const failure = ApiErrorSchema.safeParse(json);
      const error = failure.success
        ? failure.data.error
        : (STATUS_ERRORS[status] ?? `http_${status}`);
      return { ok: false, error, status };
    }
    const parsed = schema.safeParse(json);
    return parsed.success ? parsed.data : { ok: false, error: "bad_response", status };
  }

  return {
    me: () => call("GET", MINIAPP_PATHS.me, MeResponseSchema),
    createPairingCode: () => call("POST", MINIAPP_PATHS.pairingCode, PairingCodeResponseSchema),
    listContacts: () => call("GET", MINIAPP_PATHS.contacts, ContactsResponseSchema),
    addContact: (input) => call("POST", MINIAPP_PATHS.contacts, ContactResponseSchema, input),
    deleteContact: (id) => call("DELETE", miniappContactPath(id), OkResponseSchema),
    loadDemoContacts: () => call("POST", MINIAPP_PATHS.demoContacts, ContactsResponseSchema),
    listConversations: () => call("GET", MINIAPP_PATHS.conversations, ConversationsResponseSchema),
    getConversation: (id) => call("GET", miniappConversationPath(id), ConversationResponseSchema),
    getPlaybook: () => call("GET", MINIAPP_PATHS.playbook, PlaybookResponseSchema),
    getProfile: () => call("GET", MINIAPP_PATHS.profile, ProfileResponseSchema),
  };
}
