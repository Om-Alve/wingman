import type { Server } from "node:http";
import { encodeMessage, parseClientMessage } from "@backchannel/shared";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import type { Hub } from "./hub";

export const WS_PATH = "/ws";
export const PING_INTERVAL_MS = 30_000;

export type WebSocketHandle = { close(): void };

function toBuffer(data: RawData): Buffer {
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.concat(data);
  return data;
}

export function attachWebSocket(server: Server, hub: Hub): WebSocketHandle {
  const wss = new WebSocketServer({ server, path: WS_PATH });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on("connection", (socket) => {
    alive.set(socket, true);
    const session = hub.connect({
      send: (message) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(encodeMessage(message));
      },
      close: () => socket.close(),
    });
    socket.on("pong", () => alive.set(socket, true));
    socket.on("message", (data, isBinary) => {
      const bytes = toBuffer(data);
      if (isBinary) void session.receiveAudio(bytes);
      else void session.receive(parseClientMessage(bytes.toString("utf8")));
    });
    socket.on("error", (err) => console.warn(`[relay] socket error: ${err.message}`));
    socket.on("close", () => hub.disconnect(session));
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (alive.get(socket) !== true) {
        socket.terminate();
        continue;
      }
      alive.set(socket, false);
      socket.ping();
    }
  }, PING_INTERVAL_MS);

  return {
    close() {
      clearInterval(heartbeat);
      for (const socket of wss.clients) socket.close(1001, "Relay shutting down");
      wss.close();
    },
  };
}
