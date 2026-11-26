import { normalizeHandle } from "@backchannel/shared";

export type OptInAnswer = { introId: string; accepted: boolean };

export type OptInHandler = (answer: OptInAnswer) => Promise<{ reply: string }>;

export type InviteOpened = { introId: string; handle: string | undefined };

// A null reply means the handler already sent the person what they need.
export type InviteHandler = (event: InviteOpened) => Promise<{ reply: string | null }>;

export interface TelegramPort {
  canReach(handle: string): Promise<boolean>;
  // Whether the bot has a private chat with the wearer behind this uid.
  canReachWearer(uid: string): Promise<boolean>;
  sendOptIn(input: {
    introId: string;
    toHandle: string;
    text: string;
  }): Promise<{ messageId: number }>;
  sendMessage(input: { toHandle: string; text: string }): Promise<{ messageId: number }>;
  // False when the wearer has no chat with the bot.
  sendToWearer(uid: string, text: string): Promise<boolean>;
  inviteLink(introId: string): string;
  onOptInAnswer(handler: OptInHandler): void;
  onInviteOpened(handler: InviteHandler): void;
}

export type OutboxEntry =
  | { kind: "opt_in"; toHandle: string; text: string; introId: string; messageId: number }
  | { kind: "message"; toHandle: string; text: string; messageId: number }
  | { kind: "wearer"; uid: string; text: string; messageId: number };

export type FakeTelegram = TelegramPort & {
  readonly outbox: readonly OutboxEntry[];
  answer(introId: string, accepted: boolean): Promise<{ reply: string }>;
  openInvite(introId: string, handle: string | undefined): Promise<{ reply: string | null }>;
};

export const FAKE_BOT_USERNAME = "backchannel_demo_bot";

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
  let handler: OptInHandler | null = null;
  let inviteHandler: InviteHandler | null = null;

  return {
    outbox,

    async canReach(handle) {
      return reachableHandles.has(normalizeHandle(handle));
    },

    async canReachWearer(uid) {
      return reachesWearer(uid);
    },

    async sendOptIn({ introId, toHandle, text }) {
      const messageId = outbox.length + 1;
      outbox.push({ kind: "opt_in", toHandle, text, introId, messageId });
      return { messageId };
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

    inviteLink(introId) {
      return `https://t.me/${FAKE_BOT_USERNAME}?start=intro_${introId}`;
    },

    onOptInAnswer(next) {
      handler = next;
    },

    async answer(introId, accepted) {
      if (handler === null) throw new Error("No opt-in answer handler is registered");
      return handler({ introId, accepted });
    },

    onInviteOpened(next) {
      inviteHandler = next;
    },

    async openInvite(introId, handle) {
      if (inviteHandler === null) throw new Error("No invite handler is registered");
      if (handle !== undefined) reachableHandles.add(normalizeHandle(handle));
      return inviteHandler({ introId, handle });
    },
  };
}
