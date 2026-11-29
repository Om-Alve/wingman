import { z } from "zod";
import type { Database } from "../db/database";
import { transaction } from "../db/database";
import { hashToken } from "../pairing/pairing";
import type { NotionTokens } from "./oauth";
import type { Sealer } from "./seal";
import type { NotionWorkspace } from "./workspace";

const ConnectionSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string().nullable(),
  workspaceName: z.string().nullable(),
  profilePageId: z.string(),
  profileUrl: z.string(),
  playbookPageId: z.string(),
  conversationsDataSourceId: z.string(),
  peopleDataSourceId: z.string(),
});

// A wearer's Notion as the relay holds it: the tokens their sign-in gave, and the pages set up.
export type NotionConnection = NotionTokens & NotionWorkspace & { workspaceName: string | null };

// expired: Notion stopped accepting the tokens, so the wearer has to sign in again.
export type StoredConnection = { connection: NotionConnection; expired: boolean };

export type ConnectionStore = {
  get(uid: string): StoredConnection | null;
  save(uid: string, connection: NotionConnection): void;
  markExpired(uid: string): void;
  remove(uid: string): void;
  // The one-time value a sign-in carries to Notion and back, which says whose sign-in it is.
  issueState(uid: string): string;
  // The wearer the state was issued to, once, within ten minutes.
  redeemState(state: string): string | null;
};

export type ConnectionStoreDeps = { sealer: Sealer; now: () => Date; randomToken: () => string };

export const STATE_TTL_MS = 10 * 60_000;

const RowSchema = z.object({ sealed: z.string(), expired: z.number() });
const StateRowSchema = z.object({ uid: z.string(), expires_at: z.string() });

export function createConnectionStore(db: Database, deps: ConnectionStoreDeps): ConnectionStore {
  const { sealer, now, randomToken } = deps;
  const select = db.prepare("SELECT sealed, expired FROM notion_connections WHERE uid = ?");
  const upsert = db.prepare(`
    INSERT INTO notion_connections (uid, sealed, expired, connected_at) VALUES (?, ?, 0, ?)
    ON CONFLICT (uid) DO UPDATE SET sealed = excluded.sealed, expired = 0
  `);
  const expire = db.prepare("UPDATE notion_connections SET expired = 1 WHERE uid = ?");
  const remove = db.prepare("DELETE FROM notion_connections WHERE uid = ?");
  const insertState = db.prepare(
    "INSERT INTO notion_states (state_hash, uid, expires_at) VALUES (?, ?, ?)",
  );
  const selectState = db.prepare("SELECT uid, expires_at FROM notion_states WHERE state_hash = ?");
  const deleteState = db.prepare("DELETE FROM notion_states WHERE state_hash = ?");
  const deleteStale = db.prepare("DELETE FROM notion_states WHERE expires_at < ?");

  return {
    // A row sealed with another key cannot be read, so it counts as no connection.
    get(uid) {
      const row = select.get(uid);
      if (row === undefined) return null;
      const { sealed, expired } = RowSchema.parse(row);
      const opened = sealer.open(sealed);
      if (opened === null) return null;
      const connection = ConnectionSchema.safeParse(JSON.parse(opened));
      return connection.success ? { connection: connection.data, expired: expired === 1 } : null;
    },

    save(uid, connection) {
      upsert.run(uid, sealer.seal(JSON.stringify(connection)), now().toISOString());
    },

    markExpired(uid) {
      expire.run(uid);
    },

    remove(uid) {
      remove.run(uid);
    },

    issueState(uid) {
      const state = randomToken();
      const at = now();
      deleteStale.run(at.toISOString());
      insertState.run(hashToken(state), uid, new Date(at.getTime() + STATE_TTL_MS).toISOString());
      return state;
    },

    redeemState(state) {
      return transaction(db, () => {
        const hash = hashToken(state);
        const row = selectState.get(hash);
        if (row === undefined) return null;
        deleteState.run(hash);
        const { uid, expires_at } = StateRowSchema.parse(row);
        return now().getTime() > Date.parse(expires_at) ? null : uid;
      });
    },
  };
}
