import type { ClientMessage, ServerMessage } from "@backchannel/shared";

export interface RelayLink {
  send(message: ClientMessage): void;
  onMessage(handler: (message: ServerMessage) => void): void;
}
