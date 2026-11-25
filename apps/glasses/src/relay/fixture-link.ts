import {
  type ClientMessage,
  FIXTURE_CONTACTS,
  fixtureRadar,
  type ServerMessage,
} from "@backchannel/shared";
import type { RelayLink } from "./link";

export const FIXTURE_TRANSCRIPT = "Elena from TonX";

const notFound = (message: string): ServerMessage => ({
  type: "error",
  code: "not_found",
  message,
});

function dossierMatching(text: string): ServerMessage {
  const lower = text.toLowerCase();
  const contact = FIXTURE_CONTACTS.find((candidate) => {
    const first = candidate.name.split(" ")[0] ?? candidate.name;
    return lower.includes(first.toLowerCase());
  });
  return contact ? { type: "dossier", dossier: contact } : notFound(`No match for "${text}"`);
}

function answer(message: ClientMessage, now: Date): ServerMessage[] {
  switch (message.type) {
    case "hello":
      return [{ type: "snapshot", radar: fixtureRadar(now) }];
    case "lookup":
      return [dossierMatching(message.query)];
    case "utterance":
      return [dossierMatching(message.text)];
    case "open_dossier": {
      const contact = FIXTURE_CONTACTS.find((candidate) => candidate.id === message.contactId);
      return [
        contact
          ? { type: "dossier", dossier: contact }
          : notFound(`No contact "${message.contactId}"`),
      ];
    }
    case "audio_stop":
      return [
        { type: "transcript", text: FIXTURE_TRANSCRIPT, final: true },
        dossierMatching(FIXTURE_TRANSCRIPT),
      ];
    case "audio_start":
    case "execute":
    case "discard":
      return [];
  }
}

export function createFixtureLink(options: { now: () => Date; delayMs: number }): RelayLink {
  const handlers: Array<(message: ServerMessage) => void> = [];
  return {
    send(message) {
      answer(message, options.now()).forEach((reply, index) => {
        setTimeout(
          () => {
            for (const handler of handlers) handler(reply);
          },
          options.delayMs * (index + 1),
        );
      });
    },
    onMessage(handler) {
      handlers.push(handler);
    },
  };
}
