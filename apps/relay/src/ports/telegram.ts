import { normalizeHandle } from "@backchannel/shared";

export interface TelegramPort {
  canReach(handle: string): Promise<boolean>;
  // Whether the bot has a private chat with the wearer behind this uid.
  canReachWearer(uid: string): Promise<boolean>;
  sendMessage(input: { toHandle: string; text: string }): Promise<{ messageId: number }>;
  // False when the wearer has no chat with the bot.
  sendToWearer(uid: string, text: string): Promise<boolean>;
}

export type OutboxEntry =
  | { kind: "message"; toHandle: string; text: string; messageId: number }
  | { kind: "wearer"; uid: string; text: string; messageId: number };

export type FakeTelegram = TelegramPort & { readonly outbox: readonly OutboxEntry[] };

export type FakeTelegramOptions = {
  reachable: readonly string[];
  wearers?: "every" | readonly string[];
};

export function createFakeTelegram({
  reachable,
  wearers = "every",
}: FakeTelegramOptions): FakeTelegram {
  const reachableHandles = new Set(reachable.map(normalizeHandle));
  const reachesWearer = (uid: string) => wearers === "every" || wearers.includes(uid);
  const outbox: OutboxEntry[] = [];

  return {
    outbox,

    async canReach(handle) {
      return reachableHandles.has(normalizeHandle(handle));
    },

    async canReachWearer(uid) {
      return reachesWearer(uid);
    },

    async sendMessage({ toHandle, text }) {
      const messageId = outbox.length + 1;
      outbox.push({ kind: "message", toHandle, text, messageId });
      return { messageId };
    },

    async sendToWearer(uid, text) {
      if (!reachesWearer(uid)) return false;
      outbox.push({ kind: "wearer", uid, text, messageId: outbox.length + 1 });
      return true;
    },
  };
}
