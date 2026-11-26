import type { Debrief, IntroStatus, Outcome, Speaker } from "@backchannel/shared";
import { formatPlaybookLine, shortDate } from "../playbook";

export type IntroLogInput = {
  introId: string;
  personAName: string;
  personBName: string;
  context: string;
  status: IntroStatus;
};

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
};

export type AddLessonsInput = { lessons: string[]; dateIso: string; about: string };

export type SavedPage = { pageId: string; url: string | null };

export interface CrmPort {
  logIntro(input: IntroLogInput): Promise<{ rowId: string }>;
  setIntroStatus(input: { rowId: string; status: IntroStatus }): Promise<void>;
  savePerson(input: SavePersonInput): Promise<{ pageId: string }>;
  saveConversation(input: SaveConversationInput): Promise<SavedPage>;
  upsertPerson(input: UpsertPersonInput): Promise<SavedPage>;
  addLessons(input: AddLessonsInput): Promise<void>;
}

export type CoachWrites = Pick<CrmPort, "saveConversation" | "upsertPerson" | "addLessons">;

export type CrmRow = IntroLogInput & { rowId: string };

export type CrmPerson = {
  pageId: string;
  name: string;
  company: string;
  telegramHandle?: string;
  headline?: string;
  linkedinUrl?: string | null;
  lastMetIso?: string;
  notes: string[];
};

export type CrmConversation = SaveConversationInput & { pageId: string };

export type FakeCrm = CrmPort & {
  readonly rows: readonly CrmRow[];
  readonly people: readonly CrmPerson[];
  readonly conversations: readonly CrmConversation[];
  // Playbook lines in the order they were added, as the Notion page holds them.
  readonly lessons: readonly string[];
};

export const noteLine = (dateIso: string, note: string) => `${shortDate(dateIso)}: ${note}`;

export function createFakeCrm(): FakeCrm {
  const rows: CrmRow[] = [];
  const people: CrmPerson[] = [];
  const conversations: CrmConversation[] = [];
  const lessons: string[] = [];
  let createdPeople = 0;

  return {
    rows,
    people,
    conversations,
    lessons,

    async logIntro(input) {
      const rowId = `row_${rows.length + 1}`;
      rows.push({ rowId, ...input });
      return { rowId };
    },

    async setIntroStatus({ rowId, status }) {
      const row = rows.find((candidate) => candidate.rowId === rowId);
      if (row === undefined) throw new Error(`No CRM row ${rowId}`);
      row.status = status;
    },

    async savePerson({ name, company, telegramHandle, note, existingPageId }) {
      const existing = people.find((person) => person.pageId === existingPageId);
      if (existing !== undefined) {
        Object.assign(existing, { name, company, telegramHandle });
        existing.notes.push(note);
        return { pageId: existing.pageId };
      }
      const pageId = existingPageId ?? `person_${++createdPeople}`;
      people.push({ pageId, name, company, telegramHandle, notes: [note] });
      return { pageId };
    },

    async saveConversation(input) {
      const pageId = `conversation_${conversations.length + 1}`;
      conversations.push({ ...input, turns: input.turns.map((turn) => ({ ...turn })), pageId });
      return { pageId, url: null };
    },

    async upsertPerson({ name, company, headline, linkedinUrl, lastMetIso, note }) {
      const line = noteLine(lastMetIso, note);
      const existing = people.find(
        (person) => person.name === name && (company === "" || person.company === company),
      );
      if (existing !== undefined) {
        Object.assign(existing, { headline, linkedinUrl, lastMetIso });
        if (company !== "") existing.company = company;
        existing.notes.push(line);
        return { pageId: existing.pageId, url: null };
      }
      const pageId = `person_${++createdPeople}`;
      people.push({ pageId, name, company, headline, linkedinUrl, lastMetIso, notes: [line] });
      return { pageId, url: null };
    },

    async addLessons({ lessons: added, dateIso, about }) {
      lessons.push(...added.map((lesson) => formatPlaybookLine(dateIso, about, lesson)));
    },
  };
}
