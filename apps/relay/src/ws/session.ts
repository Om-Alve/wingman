import type {
  ClientMessage,
  ErrorCode,
  ParseResult,
  RadarSnapshot,
  ServerMessage,
} from "@backchannel/shared";
import type { ContactStore } from "../stores/contacts";

export type SessionIO = { send(message: ServerMessage): void; close(): void };

export type SessionDeps = {
  authenticate(deviceToken: string): { uid: string } | null;
  contacts: ContactStore;
  radar(uid: string): Promise<RadarSnapshot>;
};

export const HELLO_TIMEOUT_MS = 5_000;

type SessionState =
  | { kind: "awaiting_hello" }
  | { kind: "ready"; uid: string }
  | { kind: "closed" };

type MessageOfType = { [M in ClientMessage as M["type"]]: M };

type ReadyContext = { uid: string; contacts: ContactStore };

type ReadyHandlers = {
  [T in keyof MessageOfType]: (
    ctx: ReadyContext,
    message: MessageOfType[T],
  ) => ServerMessage | null;
};

const error = (code: ErrorCode, message: string): ServerMessage => ({
  type: "error",
  code,
  message,
});

const notYet = (): ServerMessage => error("bad_message", "Not available yet");

function lookup({ uid, contacts }: ReadyContext, text: string): ServerMessage {
  const [first] = contacts.search(uid, text);
  return first === undefined
    ? error("not_found", `No match for "${text}"`)
    : { type: "dossier", dossier: first };
}

const READY_HANDLERS: ReadyHandlers = {
  hello: () => null,
  lookup: (ctx, { query }) => lookup(ctx, query),
  utterance: (ctx, { text }) => lookup(ctx, text),
  open_dossier: ({ uid, contacts }, { contactId }) => {
    const dossier = contacts.getById(uid, contactId);
    return dossier === null
      ? error("not_found", `No contact with id "${contactId}"`)
      : { type: "dossier", dossier };
  },
  audio_start: notYet,
  audio_stop: notYet,
  execute: notYet,
  discard: notYet,
};

function handleReady<T extends keyof MessageOfType>(
  ctx: ReadyContext,
  type: T,
  message: MessageOfType[T],
): ServerMessage | null {
  return READY_HANDLERS[type](ctx, message);
}

export class Session {
  private state: SessionState = { kind: "awaiting_hello" };
  private readonly helloTimer: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly deps: SessionDeps,
    private readonly io: SessionIO,
  ) {
    this.helloTimer = setTimeout(
      () => this.fail("unauthorized", `No hello within ${HELLO_TIMEOUT_MS / 1000} seconds`),
      HELLO_TIMEOUT_MS,
    );
  }

  get readyUid(): string | null {
    return this.state.kind === "ready" ? this.state.uid : null;
  }

  receive(frame: ParseResult<ClientMessage>): Promise<void> {
    this.queue = this.queue.then(() => this.handle(frame));
    return this.queue;
  }

  deliver(message: ServerMessage): boolean {
    if (this.state.kind !== "ready") return false;
    this.io.send(message);
    return true;
  }

  dispose(): void {
    clearTimeout(this.helloTimer);
    this.state = { kind: "closed" };
  }

  private fail(code: ErrorCode, message: string): void {
    this.io.send(error(code, message));
    this.dispose();
    this.io.close();
  }

  private async handle(frame: ParseResult<ClientMessage>): Promise<void> {
    switch (this.state.kind) {
      case "closed":
        return;
      case "awaiting_hello":
        return this.handleHello(frame);
      case "ready": {
        if (!frame.ok) {
          this.io.send(error("bad_message", frame.error));
          return;
        }
        const ctx = { uid: this.state.uid, contacts: this.deps.contacts };
        const reply = handleReady(ctx, frame.message.type, frame.message);
        if (reply !== null) this.io.send(reply);
        return;
      }
    }
  }

  private async handleHello(frame: ParseResult<ClientMessage>): Promise<void> {
    if (!frame.ok) return this.fail("bad_message", frame.error);
    if (frame.message.type !== "hello") return this.fail("unauthorized", "Send hello first");
    const auth = this.deps.authenticate(frame.message.deviceToken);
    if (auth === null) return this.fail("unauthorized", "Unknown device token");

    clearTimeout(this.helloTimer);
    const radar = await this.deps.radar(auth.uid);
    if (this.state.kind === "closed") return;
    this.state = { kind: "ready", uid: auth.uid };
    this.io.send({ type: "snapshot", radar });
  }
}
