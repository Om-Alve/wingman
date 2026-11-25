import { normalizeHandle } from "@backchannel/shared";

export type OptInAnswer = { introId: string; accepted: boolean };

export type OptInHandler = (answer: OptInAnswer) => Promise<{ reply: string }>;

export interface TelegramPort {
  canReach(handle: string): Promise<boolean>;
  sendOptIn(input: {
    introId: string;
    toHandle: string;
    text: string;
  }): Promise<{ messageId: number }>;
  sendMessage(input: { toHandle: string; text: string }): Promise<{ messageId: number }>;
  inviteLink(introId: string): string;
  onOptInAnswer(handler: OptInHandler): void;
}

export type OutboxEntry =
  | { kind: "opt_in"; toHandle: string; text: string; introId: string; messageId: number }
  | { kind: "message"; toHandle: string; text: string; messageId: number };

export type FakeTelegram = TelegramPort & {
  readonly outbox: readonly OutboxEntry[];
  answer(introId: string, accepted: boolean): Promise<{ reply: string }>;
};

export const FAKE_BOT_USERNAME = "backchannel_demo_bot";

export function createFakeTelegram({ reachable }: { reachable: readonly string[] }): FakeTelegram {
  const reachableHandles = new Set(reachable.map(normalizeHandle));
  const outbox: OutboxEntry[] = [];
  let handler: OptInHandler | null = null;

  return {
    outbox,

    async canReach(handle) {
      return reachableHandles.has(normalizeHandle(handle));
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
  };
}
