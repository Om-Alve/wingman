import {
  type ClientMessage,
  encodeMessage,
  PROTOCOL_VERSION,
  parseServerMessage,
  type ServerMessage,
} from "@backchannel/shared";
import type { RelayLink } from "./link";

export type WsLinkStatus = "connecting" | "online" | "offline" | "unpaired";

export type SocketEvents = { open(): void; message(data: string): void; close(): void };

export interface WebSocketLike {
  send(data: string | Uint8Array): void;
  close(): void;
}

export type WsLinkOptions = {
  relayUrl: string;
  deviceToken: string;
  onStatus(status: WsLinkStatus): void;
  createSocket?: (url: string, events: SocketEvents) => WebSocketLike;
  setTimer?: (run: () => void, ms: number) => number;
  clearTimer?: (timer: number) => void;
};

export type WsLink = RelayLink & { reconnectNow(): void; close(): void };

// The last delay repeats for every later attempt.
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000] as const;
const MAX_RETRY_MS = 8000;

export const OFFLINE_ERROR: ServerMessage = {
  type: "error",
  code: "upstream_failed",
  message: "Offline",
};

// `failures` counts the connection attempts that ended without a snapshot since the last one
// that got one.
type Connection =
  | { kind: "connecting"; socket: WebSocketLike; failures: number }
  | { kind: "online"; socket: WebSocketLike }
  | { kind: "waiting"; failures: number; timer: number }
  | { kind: "closed" };

export function socketUrl(relayUrl: string): string {
  return `${relayUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/ws`;
}

export function retryDelayMs(failures: number): number {
  return RETRY_DELAYS_MS[failures - 1] ?? MAX_RETRY_MS;
}

// WebSocket.send refuses a view over a SharedArrayBuffer. The bridge decodes every audio frame
// into its own ArrayBuffer, so the copy below never runs for frames it delivers.
const ownsArrayBuffer = (bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> =>
  bytes.buffer instanceof ArrayBuffer;

function browserSocket(url: string, events: SocketEvents): WebSocketLike {
  const socket = new WebSocket(url);
  socket.onopen = () => events.open();
  socket.onmessage = (event) => events.message(typeof event.data === "string" ? event.data : "");
  socket.onerror = () => events.close();
  socket.onclose = () => events.close();
  return {
    send: (data) =>
      socket.send(typeof data === "string" || ownsArrayBuffer(data) ? data : data.slice()),
    close: () => socket.close(),
  };
}

export function createWsLink(options: WsLinkOptions): WsLink {
  const url = socketUrl(options.relayUrl);
  const createSocket = options.createSocket ?? browserSocket;
  const setTimer = options.setTimer ?? ((run, ms) => window.setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((timer) => window.clearTimeout(timer));
  const handlers: Array<(message: ServerMessage) => void> = [];
  let connection: Connection = { kind: "closed" };

  const deliver = (message: ServerMessage) => {
    for (const handler of handlers) handler(message);
  };

  const transmit = (socket: WebSocketLike, message: ClientMessage) => {
    console.log(`[backchannel] send ${message.type}`);
    socket.send(encodeMessage(message));
  };

  // Events from a socket the link already gave up on are ignored.
  const isCurrent = (socket: WebSocketLike) =>
    (connection.kind === "connecting" || connection.kind === "online") &&
    connection.socket === socket;

  function connect(failures: number): void {
    const socket = createSocket(url, {
      open: () => {
        if (!isCurrent(socket)) return;
        transmit(socket, {
          type: "hello",
          protocol: PROTOCOL_VERSION,
          deviceToken: options.deviceToken,
        });
      },
      message: (data) => {
        if (isCurrent(socket)) receive(socket, data);
      },
      close: () => {
        if (isCurrent(socket)) dropped();
      },
    });
    connection = { kind: "connecting", socket, failures };
    options.onStatus("connecting");
  }

  function dropped(): void {
    const failures = connection.kind === "connecting" ? connection.failures + 1 : 1;
    const timer = setTimer(() => connect(failures), retryDelayMs(failures));
    connection = { kind: "waiting", failures, timer };
    options.onStatus("offline");
  }

  function stop(): void {
    if (connection.kind === "waiting") clearTimer(connection.timer);
    if (connection.kind === "connecting" || connection.kind === "online") {
      connection.socket.close();
    }
    connection = { kind: "closed" };
  }

  function receive(socket: WebSocketLike, data: string): void {
    const parsed = parseServerMessage(data);
    if (!parsed.ok) {
      console.warn(`[backchannel] dropped frame: ${parsed.error}`);
      return;
    }
    const { message } = parsed;
    if (message.type === "error" && message.code === "unauthorized") {
      stop();
      options.onStatus("unpaired");
      return;
    }
    if (message.type === "snapshot" && connection.kind === "connecting") {
      connection = { kind: "online", socket };
      options.onStatus("online");
    }
    deliver(message);
  }

  connect(0);

  return {
    send(message) {
      if (connection.kind === "online") {
        transmit(connection.socket, message);
        return;
      }
      // A message is never queued: an execute sent after a reconnect would be one the
      // wearer no longer expects.
      console.log(`[backchannel] drop ${message.type} (offline)`);
      deliver(OFFLINE_ERROR);
    },
    // Audio is never queued either, and a dropped frame reports nothing: audio_start already
    // reported Offline for the recording it belongs to.
    sendAudio(pcm) {
      if (connection.kind === "online") connection.socket.send(pcm);
    },
    onMessage(handler) {
      handlers.push(handler);
    },
    reconnectNow() {
      if (connection.kind !== "waiting") return;
      clearTimer(connection.timer);
      connect(connection.failures);
    },
    close: stop,
  };
}
