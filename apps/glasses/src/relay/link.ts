import type { ClientMessage, ServerMessage } from "@backchannel/shared";

export interface RelayLink {
  send(message: ClientMessage): void;
  // One microphone frame, 16 kHz signed 16-bit little-endian mono PCM, sent as is.
  sendAudio(pcm: Uint8Array): void;
  onMessage(handler: (message: ServerMessage) => void): void;
}
