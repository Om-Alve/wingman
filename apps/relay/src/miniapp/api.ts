import {
  type ApiError,
  type ContactResponse,
  type ContactsResponse,
  type ConversationResponse,
  type ConversationsResponse,
  FIXTURE_CONTACTS,
  type IntrosResponse,
  type MeResponse,
  MINIAPP_PATHS,
  NewContactInputSchema,
  type OkResponse,
  type PairingCodeResponse,
  type PlaybookResponse,
  type ProfileResponse,
} from "@backchannel/shared";
import { Hono } from "hono";
import { playbookLesson } from "../playbook";
import type { Services } from "../services";
import { cutOnLines } from "../text";
import { type MiniappAuthConfig, type MiniappCaller, resolveCaller } from "./auth";
import { newContactDossier } from "./contacts";

export type MiniappApiDeps = {
  services: Pick<
    Services,
    | "pairing"
    | "contacts"
    | "intros"
    | "conversations"
    | "profile"
    | "notionUrls"
    | "adapterModes"
    | "now"
    | "newId"
  >;
  auth: MiniappAuthConfig;
  botUsername: string | null;
};

type MiniappEnv = { Variables: { caller: MiniappCaller } };

const error = (code: string): ApiError => ({ ok: false, error: code });

export const PROFILE_PREVIEW_CHARS = 400;

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause;
}

export function createMiniappApi({
  services,
  auth,
  botUsername,
}: MiniappApiDeps): Hono<MiniappEnv> {
  const { pairing, contacts, intros } = services;
  const api = new Hono<MiniappEnv>();

  api.use(`${MINIAPP_PATHS.api}/*`, async (c, next) => {
    const resolved = resolveCaller(c.req.header("Authorization"), auth, services.now());
    if (resolved.kind === "rejected") return c.json(error("unauthorized"), 401);
    const { caller } = resolved;
    pairing.upsertUser({
      uid: caller.uid,
      name: caller.name,
      telegram:
        resolved.kind === "telegram"
          ? { userId: resolved.telegramUserId, handle: caller.telegramHandle }
          : null,
    });
    c.set("caller", caller);
    await next();
  });

  api.get(MINIAPP_PATHS.me, (c) => {
    const body: MeResponse = {
      ok: true,
      user: c.get("caller"),
      adapters: services.adapterModes,
      devices: pairing.deviceSummary(c.get("caller").uid),
      botUsername,
    };
    return c.json(body);
  });

  api.post(MINIAPP_PATHS.pairingCode, (c) => {
    const body: PairingCodeResponse = { ok: true, ...pairing.issueCode(c.get("caller").uid) };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.contacts, (c) => {
    const body: ContactsResponse = { ok: true, contacts: contacts.listAll(c.get("caller").uid) };
    return c.json(body);
  });

  api.post(MINIAPP_PATHS.contacts, async (c) => {
    const parsed = NewContactInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json(error("bad_request"), 400);
    const { uid } = c.get("caller");
    const { telegramHandle } = parsed.data;
    if (telegramHandle !== undefined && contacts.findByHandle(uid, telegramHandle) !== null) {
      return c.json(error("duplicate_handle"), 409);
    }
    const contact = newContactDossier(parsed.data, services.newId(), services.now());
    contacts.upsert(uid, contact);
    const body: ContactResponse = { ok: true, contact };
    return c.json(body, 201);
  });

  api.delete(MINIAPP_PATHS.contact, (c) => {
    if (!contacts.remove(c.get("caller").uid, c.req.param("id"))) {
      return c.json(error("not_found"), 404);
    }
    const body: OkResponse = { ok: true };
    return c.json(body);
  });

  api.post(MINIAPP_PATHS.demoContacts, (c) => {
    const { uid } = c.get("caller");
    for (const contact of FIXTURE_CONTACTS) contacts.upsert(uid, contact);
    const body: ContactsResponse = { ok: true, contacts: contacts.listAll(uid) };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.intros, (c) => {
    const body: IntrosResponse = { ok: true, intros: intros.listByRequester(c.get("caller").uid) };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.conversations, (c) => {
    const body: ConversationsResponse = {
      ok: true,
      conversations: services.conversations.list(c.get("caller").uid),
    };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.conversation, (c) => {
    const conversation = services.conversations.get(c.get("caller").uid, c.req.param("id"));
    if (conversation === null) return c.json(error("not_found"), 404);
    const body: ConversationResponse = { ok: true, conversation };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.playbook, async (c) => {
    const lines = await services.profile.playbook(c.get("caller").uid).catch((cause: unknown) => {
      console.warn(`[relay] mini app playbook unavailable: ${describe(cause)}`);
      return null;
    });
    if (lines === null) return c.json(error("upstream_failed"), 502);
    const now = services.now();
    const body: PlaybookResponse = {
      ok: true,
      lessons: lines.map((line) => playbookLesson(line, now)),
      notionUrl: services.notionUrls.playbook,
    };
    return c.json(body);
  });

  api.get(MINIAPP_PATHS.profile, async (c) => {
    const wearer = await services.profile
      .wearerProfile(c.get("caller").uid)
      .then((found) => ({ found }))
      .catch((cause: unknown) => {
        console.warn(`[relay] mini app profile unavailable: ${describe(cause)}`);
        return null;
      });
    if (wearer === null) return c.json(error("upstream_failed"), 502);
    const { found } = wearer;
    const body: ProfileResponse = {
      ok: true,
      profile:
        found === null
          ? null
          : {
              name: found.name,
              preview: cutOnLines(found.summary, PROFILE_PREVIEW_CHARS),
              notionUrl: services.notionUrls.profile,
            },
    };
    return c.json(body);
  });

  return api;
}
