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

// No wearer has a chat with the fake bot until a test or a dev route says so, so a debrief
// never offers a recap that would go nowhere.
export type FakeTelegram = TelegramPort & {
  readonly outbox: readonly OutboxEntry[];
  reachWearer(uid: string): void;
};

export type FakeTelegramOptions = {
  reachable: readonly string[];
  wearers?: readonly string[];
};

export function createFakeTelegram({ reachable, wearers = [] }: FakeTelegramOptions): FakeTelegram {
  const reachableHandles = new Set(reachable.map(normalizeHandle));
  const reachableWearers = new Set(wearers);
  const outbox: OutboxEntry[] = [];

  return {
    outbox,

    reachWearer(uid) {
      reachableWearers.add(uid);
    },

    async canReach(handle) {
      return reachableHandles.has(normalizeHandle(handle));
    },

    async canReachWearer(uid) {
      return reachableWearers.has(uid);
    },

    async sendMessage({ toHandle, text }) {
      const messageId = outbox.length + 1;
      outbox.push({ kind: "message", toHandle, text, messageId });
      return { messageId };
    },

    async sendToWearer(uid, text) {
      if (!reachableWearers.has(uid)) return false;
      outbox.push({ kind: "wearer", uid, text, messageId: outbox.length + 1 });
      return true;
    },
  };
}
