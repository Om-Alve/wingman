import type {
  ClientMessage,
  ErrorCode,
  ParseResult,
  RadarSnapshot,
  ServerMessage,
} from "@backchannel/shared";
import type { IntentService } from "../intents/service";
import type { IntroWorkflow } from "../intros/workflow";
import type { ContactStore } from "../stores/contacts";

export type SessionIO = { send(message: ServerMessage): void; close(): void };

export type SessionDeps = {
  authenticate(deviceToken: string): { uid: string } | null;
  contacts: ContactStore;
  intents: IntentService;
  workflow: Pick<IntroWorkflow, "execute">;
  radar(uid: string): Promise<RadarSnapshot>;
};

export const HELLO_TIMEOUT_MS = 5_000;

type SessionState =
  | { kind: "awaiting_hello" }
  | { kind: "ready"; uid: string }
  | { kind: "closed" };

type MessageOfType = { [M in ClientMessage as M["type"]]: M };

type ReadyContext = Pick<SessionDeps, "contacts" | "intents" | "workflow"> & { uid: string };

type Reply = ServerMessage | null;

type ReadyHandlers = {
  [T in keyof MessageOfType]: (
    ctx: ReadyContext,
    message: MessageOfType[T],
  ) => Reply | Promise<Reply>;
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
  utterance: ({ uid, intents }, { text }) => intents.handleUtterance(uid, text),
  open_dossier: ({ uid, contacts }, { contactId }) => {
    const dossier = contacts.getById(uid, contactId);
    return dossier === null
      ? error("not_found", `No contact with id "${contactId}"`)
      : { type: "dossier", dossier };
  },
  audio_start: notYet,
  audio_stop: notYet,
  execute: ({ uid, workflow }, { planId, itemIds }) => workflow.execute(uid, planId, itemIds),
  discard: ({ uid, intents }, { planId }) => {
    intents.discard(uid, planId);
    return null;
  },
};

function handleReady<T extends keyof MessageOfType>(
  ctx: ReadyContext,
  type: T,
  message: MessageOfType[T],
): Reply | Promise<Reply> {
  return READY_HANDLERS[type](ctx, message);
}

async function replyTo(ctx: ReadyContext, message: ClientMessage): Promise<Reply> {
  try {
    return await handleReady(ctx, message.type, message);
  } catch (cause) {
    console.error(`[relay] ${message.type} handler failed`, cause);
    return error("upstream_failed", "Something went wrong");
  }
}

export class Session {
  private state: SessionState = { kind: "awaiting_hello" };
  private readonly helloTimer: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private queued = 0;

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

  // Resolves once the frame and every push queued behind it have been sent.
  async receive(frame: ParseResult<ClientMessage>): Promise<void> {
    await this.enqueue(() => this.handle(frame));
    while (this.queued > 0) await this.queue;
  }

  // A push caused by a frame, such as the intro update after an execute, must follow that
  // frame's reply, so a push waits behind any queued work.
  deliver(message: ServerMessage): boolean {
    if (this.state.kind !== "ready") return false;
    if (this.queued === 0) {
      this.io.send(message);
    } else {
      void this.enqueue(() => {
        if (this.state.kind === "ready") this.io.send(message);
      });
    }
    return true;
  }

  dispose(): void {
    clearTimeout(this.helloTimer);
    this.state = { kind: "closed" };
  }

  private enqueue(work: () => void | Promise<void>): Promise<void> {
    this.queued++;
    this.queue = this.queue.then(work).finally(() => {
      this.queued--;
    });
    return this.queue;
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
        const { contacts, intents, workflow } = this.deps;
        const ctx = { uid: this.state.uid, contacts, intents, workflow };
        const reply = await replyTo(ctx, frame.message);
        if (reply !== null && this.state.kind === "ready") this.io.send(reply);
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
    const radar = await this.deps.radar(auth.uid).catch((cause: unknown) => {
      console.error("[relay] radar for hello failed", cause);
      return null;
    });
    if (this.state.kind === "closed") return;
    if (radar === null) return this.fail("upstream_failed", "Something went wrong");
    this.state = { kind: "ready", uid: auth.uid };
    this.io.send({ type: "snapshot", radar });
  }
}
