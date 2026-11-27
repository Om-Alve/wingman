import type { Debrief, Outcome, Speaker } from "@backchannel/shared";
import { formatPlaybookLine, shortDate } from "../playbook";

export type SavePersonInput = {
  name: string;
  company: string;
  telegramHandle?: string;
  note: string;
  existingPageId?: string;
};

export type ConversationTurn = { speaker: Speaker; text: string };

export type SaveConversationInput = {
  title: string;
  person: string;
  company: string;
  goal: string;
  outcome: Outcome;
  dateIso: string;
  minutes: number;
  debrief: Debrief;
  turns: ConversationTurn[];
};

export type UpsertPersonInput = {
  name: string;
  company: string;
  headline: string;
  linkedinUrl: string | null;
  lastMetIso: string;
  note: string;
  // The conversation page this debrief saved, linked from the person's page. Null when the
  // wearer switched that write off.
  conversationPageId: string | null;
};

export type AddLessonsInput = { lessons: string[]; dateIso: string; about: string };

export type SavedPage = { pageId: string; url: string | null };

export interface CrmPort {
  savePerson(input: SavePersonInput): Promise<{ pageId: string }>;
  saveConversation(input: SaveConversationInput): Promise<SavedPage>;
  upsertPerson(input: UpsertPersonInput): Promise<SavedPage>;
  addLessons(input: AddLessonsInput): Promise<void>;
}

export type CoachWrites = Pick<CrmPort, "saveConversation" | "upsertPerson" | "addLessons">;

export type CrmPerson = {
  pageId: string;
  name: string;
  company: string;
  telegramHandle?: string;
  headline?: string;
  linkedinUrl?: string | null;
  lastMetIso?: string;
  notes: string[];
  conversationPageIds: string[];
};

export type CrmConversation = SaveConversationInput & { pageId: string };

export type FakeCrm = CrmPort & {
  readonly people: readonly CrmPerson[];
  readonly conversations: readonly CrmConversation[];
  // Playbook lines in the order they were added, as the Notion page holds them.
  readonly lessons: readonly string[];
};

export const noteLine = (dateIso: string, note: string) => `${shortDate(dateIso)}: ${note}`;

export function createFakeCrm(): FakeCrm {
  const people: CrmPerson[] = [];
  const conversations: CrmConversation[] = [];
  const lessons: string[] = [];
  let createdPeople = 0;

  return {
    people,
    conversations,
    lessons,

    async savePerson({ name, company, telegramHandle, note, existingPageId }) {
      const existing = people.find((person) => person.pageId === existingPageId);
      if (existing !== undefined) {
        Object.assign(existing, { name, company, telegramHandle });
        existing.notes.push(note);
        return { pageId: existing.pageId };
      }
      const pageId = existingPageId ?? `person_${++createdPeople}`;
      people.push({
        pageId,
        name,
        company,
        telegramHandle,
        notes: [note],
        conversationPageIds: [],
      });
      return { pageId };
    },

    async saveConversation(input) {
      const pageId = `conversation_${conversations.length + 1}`;
      conversations.push({ ...input, turns: input.turns.map((turn) => ({ ...turn })), pageId });
      return { pageId, url: null };
    },

    async upsertPerson(input) {
      const { name, company, headline, linkedinUrl, lastMetIso, note, conversationPageId } = input;
      const line = noteLine(lastMetIso, note);
      const linked = conversationPageId === null ? [] : [conversationPageId];
      const existing = people.find(
        (person) => person.name === name && (company === "" || person.company === company),
      );
      if (existing !== undefined) {
        Object.assign(existing, { headline, linkedinUrl, lastMetIso });
        if (company !== "") existing.company = company;
        existing.notes.push(line);
        existing.conversationPageIds.push(...linked);
        return { pageId: existing.pageId, url: null };
      }
      const pageId = `person_${++createdPeople}`;
      people.push({
        pageId,
        name,
        company,
        headline,
        linkedinUrl,
        lastMetIso,
        notes: [line],
        conversationPageIds: linked,
      });
      return { pageId, url: null };
    },

    async addLessons({ lessons: added, dateIso, about }) {
      lessons.push(...added.map((lesson) => formatPlaybookLine(dateIso, about, lesson)));
    },
  };
}
