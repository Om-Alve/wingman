import { normalizeHandle } from "@backchannel/shared";
import { z } from "zod";
import { type Database, transaction } from "../db/database";
import type { StoreDeps } from "./deps";

export type TelegramChat = {
  telegramUserId: number;
  chatId: number;
  handle: string | undefined;
  firstName: string;
};

export type TelegramChatStore = {
  upsert(chat: TelegramChat): void;
  findByHandle(handle: string): TelegramChat | null;
  findByUserId(telegramUserId: number): TelegramChat | null;
  // The chat of the Telegram account linked to this relay user.
  findByUid(uid: string): TelegramChat | null;
};

const ChatRowSchema = z.object({
  telegram_user_id: z.number().int(),
  chat_id: z.number().int(),
  handle: z.string().nullable(),
  first_name: z.string(),
});

function parseChatRow(raw: unknown): TelegramChat {
  const row = ChatRowSchema.parse(raw);
  return {
    telegramUserId: row.telegram_user_id,
    chatId: row.chat_id,
    handle: row.handle ?? undefined,
    firstName: row.first_name,
  };
}

export function createTelegramChatStore(
  db: Database,
  deps: Pick<StoreDeps, "now">,
): TelegramChatStore {
  const releaseHandle = db.prepare(
    "UPDATE telegram_chats SET handle = NULL, updated_at = ? WHERE handle = ? AND telegram_user_id != ?",
  );
  const upsertRow = db.prepare(`
    INSERT INTO telegram_chats (telegram_user_id, chat_id, handle, first_name, started_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (telegram_user_id) DO UPDATE SET
      chat_id = excluded.chat_id,
      handle = excluded.handle,
      first_name = excluded.first_name,
      updated_at = excluded.updated_at
  `);
  const columns = "telegram_user_id, chat_id, handle, first_name";
  const selectByHandle = db.prepare(`SELECT ${columns} FROM telegram_chats WHERE handle = ?`);
  const selectByUserId = db.prepare(
    `SELECT ${columns} FROM telegram_chats WHERE telegram_user_id = ?`,
  );
  const selectByUid = db.prepare(
    `SELECT c.telegram_user_id, c.chat_id, c.handle, c.first_name FROM telegram_chats c
     JOIN users u ON u.telegram_user_id = c.telegram_user_id WHERE u.uid = ?`,
  );

  return {
    upsert({ telegramUserId, chatId, handle, firstName }) {
      const normalized = handle === undefined ? null : normalizeHandle(handle);
      const at = deps.now().toISOString();
      transaction(db, () => {
        if (normalized !== null) releaseHandle.run(at, normalized, telegramUserId);
        upsertRow.run(telegramUserId, chatId, normalized, firstName, at, at);
      });
    },

    findByHandle(handle) {
      const row = selectByHandle.get(normalizeHandle(handle));
      return row === undefined ? null : parseChatRow(row);
    },

    findByUserId(telegramUserId) {
      const row = selectByUserId.get(telegramUserId);
      return row === undefined ? null : parseChatRow(row);
    },

    findByUid(uid) {
      const row = selectByUid.get(uid);
      return row === undefined ? null : parseChatRow(row);
    },
  };
}
