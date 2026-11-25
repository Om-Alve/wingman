import type { IntroStatus } from "@backchannel/shared";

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

export interface CrmPort {
  logIntro(input: IntroLogInput): Promise<{ rowId: string }>;
  setIntroStatus(input: { rowId: string; status: IntroStatus }): Promise<void>;
  savePerson(input: SavePersonInput): Promise<{ pageId: string }>;
}

export type CrmRow = IntroLogInput & { rowId: string };

export type CrmPerson = {
  pageId: string;
  name: string;
  company: string;
  telegramHandle?: string;
  notes: string[];
};

export type FakeCrm = CrmPort & {
  readonly rows: readonly CrmRow[];
  readonly people: readonly CrmPerson[];
};

export function createFakeCrm(): FakeCrm {
  const rows: CrmRow[] = [];
  const people: CrmPerson[] = [];
  let createdPeople = 0;

  return {
    rows,
    people,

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
  };
}
