import type { ContactDossier, Intent } from "@backchannel/shared";

export type KnownPerson = { name: string; company: string };

export type RouteIntentInput = { transcript: string; knownPeople: KnownPerson[] };

export type DraftInput = { personA: ContactDossier; personB: ContactDossier; context: string };

export interface LlmPort {
  routeIntent(input: RouteIntentInput): Promise<Intent>;
  draftOptIn(input: DraftInput): Promise<string>;
  draftIntro(input: DraftInput): Promise<string>;
}

const DEFAULT_INTRO_CONTEXT = "a quick intro";

const WARM_INTRO_PATTERN =
  /^(?:introduce|intro|connect)\s+(.+?)\s+(?:to|with|and)\s+(.+?)(?:\s+(?:about|regarding|re|on):?\s+(.+))?$/i;

const LOOKUP_PREFIX = /^(?:check|look up|lookup|who is|find)\s+/i;

export function firstName(contact: ContactDossier): string {
  return contact.name.split(/\s+/)[0] ?? contact.name;
}

function introduce(contact: ContactDossier): string {
  const where =
    contact.role === undefined ? contact.company : `${contact.role} at ${contact.company}`;
  return `${firstName(contact)} (${where})`;
}

function cleanTranscript(transcript: string): string {
  return transcript.trim().replace(/[.?!]$/, "");
}

function routeByRules(transcript: string): Intent {
  const text = cleanTranscript(transcript);
  if (text === "") return { kind: "UNKNOWN", transcript: text };

  const intro = WARM_INTRO_PATTERN.exec(text);
  if (intro !== null) {
    const [, personA = "", personB = "", context = DEFAULT_INTRO_CONTEXT] = intro;
    return { kind: "WARM_INTRO", personA, personB, context };
  }

  return { kind: "LOOKUP", query: text.replace(LOOKUP_PREFIX, "") };
}

export function createRuleBasedLlm(): LlmPort {
  return {
    async routeIntent({ transcript }) {
      return routeByRules(transcript);
    },
    async draftOptIn({ personA, context }) {
      return `Want an intro to ${firstName(personA)} (${personA.company}) re: ${context}?`;
    },
    async draftIntro({ personA, personB, context }) {
      return [
        `${firstName(personA)}, meet ${introduce(personB)}.`,
        `${firstName(personB)}, meet ${introduce(personA)}.`,
        `You two should talk about ${context}.`,
      ].join(" ");
    },
  };
}
