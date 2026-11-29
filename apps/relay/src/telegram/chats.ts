import { z } from "zod";
import { type Database, transaction } from "../db/database";
import { hashToken } from "../pairing/pairing";

// The Telegram chat each wearer connected to the relay's bot, and the codes that connect one.
export type ChatStore = {
  // The one-time value the connect link carries into Telegram, which says whose chat it is.
  // randomToken is base64url of 32 bytes, so it fits the 64 characters Telegram allows a start.
  issueCode(uid: string): string;
  // The wearer the code was issued to, once, within ten minutes.
  redeem(code: string): string | null;
  connect(uid: string, chatId: string): void;
  chatOf(uid: string): string | null;
  forget(uid: string): void;
};

type ChatStoreDeps = { now: () => Date; randomToken: () => string };

export const CODE_TTL_MS = 10 * 60_000;

const ChatRowSchema = z.object({ chat_id: z.string() });
const CodeRowSchema = z.object({ uid: z.string(), expires_at: z.string() });

export function createChatStore(db: Database, deps: ChatStoreDeps): ChatStore {
  const { now, randomToken } = deps;
  const select = db.prepare("SELECT chat_id FROM telegram_chats WHERE uid = ?");
  const upsert = db.prepare(`
    INSERT INTO telegram_chats (uid, chat_id, connected_at) VALUES (?, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET chat_id = excluded.chat_id, connected_at = excluded.connected_at
  `);
  const remove = db.prepare("DELETE FROM telegram_chats WHERE uid = ?");
  const insertCode = db.prepare(
    "INSERT INTO telegram_codes (code_hash, uid, expires_at) VALUES (?, ?, ?)",
  );
  const selectCode = db.prepare("SELECT uid, expires_at FROM telegram_codes WHERE code_hash = ?");
  const deleteCode = db.prepare("DELETE FROM telegram_codes WHERE code_hash = ?");
  const deleteStale = db.prepare("DELETE FROM telegram_codes WHERE expires_at < ?");

  return {
    issueCode(uid) {
      const code = randomToken();
      const at = now();
      deleteStale.run(at.toISOString());
      insertCode.run(hashToken(code), uid, new Date(at.getTime() + CODE_TTL_MS).toISOString());
      return code;
    },

    redeem(code) {
      return transaction(db, () => {
        const hash = hashToken(code);
        const row = selectCode.get(hash);
        if (row === undefined) return null;
        deleteCode.run(hash);
        const { uid, expires_at } = CodeRowSchema.parse(row);
        return now().getTime() > Date.parse(expires_at) ? null : uid;
      });
    },

    connect(uid, chatId) {
      upsert.run(uid, chatId, now().toISOString());
    },

    chatOf(uid) {
      const row = select.get(uid);
      return row === undefined ? null : ChatRowSchema.parse(row).chat_id;
    },

    forget(uid) {
      remove.run(uid);
    },
  };
}
