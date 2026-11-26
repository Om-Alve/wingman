import {
  type ActionPlan,
  type ClientMessage,
  type ContactDossier,
  FIXTURE_CONTACTS,
  fixtureRadar,
  type IntroSummary,
  type ServerMessage,
} from "@backchannel/shared";
import type { RelayLink } from "./link";

// Each audio_stop stands in for the next utterance, so a scripted walk is deterministic.
export const FIXTURE_AUDIO_SCRIPT = [
  "Elena from TonX",
  "Intro Elena to Alex about Even G2 distribution",
] as const;

const INTRO_UTTERANCE = /^\s*intro\s+(\w+)\b.*?\bto\s+(\w+)(?:\s+about\s+(.+?))?[\s.!?]*$/i;

type IntroRequest = { personA: string; personB: string; context: string | null };

type DraftIntro = { optInItemId: string; intro: IntroSummary };

type Reply = { message: ServerMessage; afterMs: number };

const immediate = (message: ServerMessage): Reply => ({ message, afterMs: 0 });

const notFound = (message: string): ServerMessage => ({
  type: "error",
  code: "not_found",
  message,
});

const firstNameOf = (contact: ContactDossier) => contact.name.split(" ")[0] ?? contact.name;

function contactNamed(first: string): ContactDossier | undefined {
  return FIXTURE_CONTACTS.find(
    (contact) => firstNameOf(contact).toLowerCase() === first.toLowerCase(),
  );
}

function parseIntroRequest(text: string): IntroRequest | null {
  const match = text.match(INTRO_UTTERANCE);
  if (!match?.[1] || !match[2]) return null;
  return { personA: match[1], personB: match[2], context: match[3]?.trim() || null };
}

function dossierMatching(text: string): ServerMessage {
  const lower = text.toLowerCase();
  const contact = FIXTURE_CONTACTS.find((candidate) =>
    lower.includes(firstNameOf(candidate).toLowerCase()),
  );
  return contact ? { type: "dossier", dossier: contact } : notFound(`No match for "${text}"`);
}

export type AudioTally = { frames: number; bytes: number };

export type FixtureLink = RelayLink & { audioReceived(): AudioTally };

export function createFixtureLink(options: {
  now: () => Date;
  delayMs: number;
  acceptDelayMs?: number;
}): FixtureLink {
  const acceptDelayMs = options.acceptDelayMs ?? 4000;
  const handlers: Array<(message: ServerMessage) => void> = [];
  const drafts = new Map<string, DraftIntro>();
  let audioStops = 0;
  let plansMade = 0;
  const audio: AudioTally = { frames: 0, bytes: 0 };

  function planIntro(request: IntroRequest, at: Date): ServerMessage {
    const a = contactNamed(request.personA);
    const b = contactNamed(request.personB);
    if (a === undefined) return notFound(`No match for "${request.personA}"`);
    if (b === undefined) return notFound(`No match for "${request.personB}"`);
    if (b.telegramHandle === undefined) return notFound(`No Telegram handle for ${b.name}`);
    plansMade += 1;
    const id = `plan-${plansMade}`;
    const topic = request.context === null ? "" : ` re: ${request.context}`;
    const plan: ActionPlan = {
      id,
      kind: "WARM_INTRO",
      title: `Intro ${firstNameOf(a)} to ${firstNameOf(b)}`,
      items: [
        {
          id: "opt-in",
          enabled: true,
          action: {
            kind: "TG_OPT_IN",
            to: b.telegramHandle,
            text: `Want an intro to ${firstNameOf(a)} (${a.company})${topic}?`,
          },
        },
        {
          id: "log",
          enabled: true,
          action: {
            kind: "NOTION_LOG_INTRO",
            summary: `${firstNameOf(a)} <-> ${firstNameOf(b)} (Pending)`,
          },
        },
      ],
    };
    drafts.set(id, {
      optInItemId: "opt-in",
      intro: {
        id: `intro-${id}`,
        personAName: a.name,
        personBName: b.name,
        context: request.context ?? "",
        status: "PENDING_OPT_IN",
        updatedAt: at.toISOString(),
      },
    });
    return { type: "plan", plan };
  }

  function utterance(text: string, at: Date): ServerMessage {
    const request = parseIntroRequest(text);
    return request === null ? dossierMatching(text) : planIntro(request, at);
  }

  function execute(planId: string, itemIds: string[], at: Date): Reply[] {
    const draft = drafts.get(planId);
    if (draft === undefined) return [immediate(notFound(`No plan "${planId}"`))];
    drafts.delete(planId);
    const executed = immediate({
      type: "executed",
      planId,
      results: itemIds.map((itemId) => ({ itemId, ok: true })),
    });
    if (!itemIds.includes(draft.optInItemId)) return [executed];
    // The target tapping Accept on the opt-in card, after a pause.
    const acceptedAt = new Date(at.getTime() + acceptDelayMs).toISOString();
    return [
      executed,
      immediate({ type: "intro_update", intro: draft.intro }),
      {
        message: {
          type: "intro_update",
          intro: { ...draft.intro, status: "CONNECTED", updatedAt: acceptedAt },
        },
        afterMs: acceptDelayMs,
      },
    ];
  }

  function answer(message: ClientMessage, at: Date): Reply[] {
    switch (message.type) {
      case "hello":
        return [immediate({ type: "snapshot", radar: fixtureRadar(at) })];
      case "lookup":
        return [immediate(dossierMatching(message.query))];
      case "utterance":
        return [immediate(utterance(message.text, at))];
      case "open_dossier": {
        const contact = FIXTURE_CONTACTS.find((candidate) => candidate.id === message.contactId);
        return [
          immediate(
            contact
              ? { type: "dossier", dossier: contact }
              : notFound(`No contact "${message.contactId}"`),
          ),
        ];
      }
      case "audio_stop": {
        const text = FIXTURE_AUDIO_SCRIPT[audioStops % FIXTURE_AUDIO_SCRIPT.length] ?? "";
        audioStops += 1;
        return [
          immediate({ type: "transcript", text, final: true }),
          immediate(utterance(text, at)),
        ];
      }
      case "execute":
        return execute(message.planId, message.itemIds, at);
      case "discard":
        drafts.delete(message.planId);
        return [];
      case "audio_start":
      case "live_start":
      case "live_stop":
      case "cue_request":
      case "open_brief":
        return [];
    }
  }

  return {
    send(message) {
      answer(message, options.now()).forEach((reply, index) => {
        setTimeout(
          () => {
            for (const handler of handlers) handler(reply.message);
          },
          options.delayMs * (index + 1) + reply.afterMs,
        );
      });
    },
    sendAudio(pcm) {
      audio.frames += 1;
      audio.bytes += pcm.byteLength;
    },
    onMessage(handler) {
      handlers.push(handler);
    },
    audioReceived: () => ({ ...audio }),
  };
}
