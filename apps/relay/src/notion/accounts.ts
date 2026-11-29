import type { NotionStatus } from "@wingman/shared";
import { createNotionCrm } from "../ports/crm-notion";
import type { Fetch } from "../ports/fetch";
import { createNotionClient, type RenewableToken } from "../ports/notion-api";
import { createNotionProfile } from "../ports/profile-notion";
import type { Records } from "../records/records";
import type { ProfileStore } from "../stores/profiles";
import type { ConnectionStore } from "./connections";
import {
  authorizeUrl,
  exchangeCode,
  type NotionOAuthConfig,
  refreshTokens,
  revokeToken,
} from "./oauth";
import { setUpWorkspace } from "./workspace";

export type ConnectResult = "connected" | "stale_link" | "failed";

// Each wearer's own Notion: signing in to it, the records kept in it, and signing out.
export type NotionAccounts = {
  status(uid: string): Exclude<NotionStatus, { state: "unavailable" }>;
  // The Notion page where the wearer signs in and picks what to share.
  connectUrl(uid: string): string;
  // Notion sent the browser back: trade the code for tokens and set up the wearer's pages.
  finish(state: string, code: string): Promise<ConnectResult>;
  disconnect(uid: string): Promise<void>;
  // Null when the wearer has no Notion the relay can use, so the relay keeps their records.
  records(uid: string): Records | null;
  // Drops what was built for a wearer, as when the name their profile is read under changes.
  forget(uid: string): void;
};

export type NotionAccountsDeps = {
  oauth: NotionOAuthConfig;
  store: ConnectionStore;
  profiles: ProfileStore;
  fetchImpl: Fetch;
  now: () => Date;
};

export function createNotionAccounts(deps: NotionAccountsDeps): NotionAccounts {
  const { oauth, store, profiles, fetchImpl, now } = deps;
  const built = new Map<string, Records>();
  const renewing = new Map<string, Promise<boolean>>();

  // Notion gives a new refresh token with each new access token, so two requests refused at once
  // must share one renewal: the second would send a refresh token already spent.
  async function renew(uid: string): Promise<boolean> {
    const stored = store.get(uid);
    if (stored === null) return false;
    const { refreshToken } = stored.connection;
    const tokens =
      refreshToken === null ? null : await refreshTokens(oauth, refreshToken, fetchImpl);
    if (tokens === null) {
      store.markExpired(uid);
      built.delete(uid);
      return false;
    }
    store.save(uid, { ...stored.connection, ...tokens });
    return true;
  }

  const tokenOf = (uid: string): RenewableToken => ({
    current: () => store.get(uid)?.connection.accessToken ?? "",
    renew() {
      const running = renewing.get(uid);
      if (running !== undefined) return running;
      const started = renew(uid)
        .catch(() => false)
        .finally(() => renewing.delete(uid));
      renewing.set(uid, started);
      return started;
    },
  });

  return {
    status(uid) {
      const stored = store.get(uid);
      if (stored === null) return { state: "disconnected" };
      if (stored.expired) return { state: "expired" };
      const { workspaceName, profileUrl } = stored.connection;
      return { state: "connected", workspaceName, profileUrl };
    },

    connectUrl: (uid) => authorizeUrl(oauth, store.issueState(uid)),

    async finish(state, code) {
      const uid = store.redeemState(state);
      if (uid === null) return "stale_link";
      try {
        const grant = await exchangeCode(oauth, code, fetchImpl);
        const client = createNotionClient({ token: grant.accessToken, fetchImpl });
        const workspace = await setUpWorkspace(client, profiles.get(uid)?.profile ?? "");
        store.save(uid, { ...grant, ...workspace });
        built.delete(uid);
        return "connected";
      } catch (cause) {
        console.error(
          `[relay] notion sign-in failed: ${cause instanceof Error ? cause.message : "unknown"}`,
        );
        return "failed";
      }
    },

    async disconnect(uid) {
      const stored = store.get(uid);
      store.remove(uid);
      built.delete(uid);
      if (stored !== null) await revokeToken(oauth, stored.connection.accessToken, fetchImpl);
    },

    records(uid) {
      const ready = built.get(uid);
      if (ready !== undefined) return ready;
      const stored = store.get(uid);
      if (stored === null || stored.expired) return null;
      const { profilePageId, playbookPageId, conversationsDataSourceId, peopleDataSourceId } =
        stored.connection;
      const token = tokenOf(uid);
      const crm = createNotionCrm({
        token,
        fetchImpl,
        conversationsDataSourceId,
        peopleDataSourceId,
        playbookPageId,
        testPrefix: "",
      });
      const records: Records = {
        profile: createNotionProfile({
          token,
          profilePageId,
          playbookPageId,
          wearerName: profiles.get(uid)?.name ?? null,
          fetchImpl,
          now,
        }),
        lessons: crm,
        pages: crm,
      };
      built.set(uid, records);
      return records;
    },

    forget(uid) {
      built.delete(uid);
    },
  };
}
