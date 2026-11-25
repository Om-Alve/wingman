import type { IntroStatus } from "@backchannel/shared";

export type IntroLogInput = {
  introId: string;
  personAName: string;
  personBName: string;
  context: string;
  status: IntroStatus;
};

export interface CrmPort {
  logIntro(input: IntroLogInput): Promise<{ rowId: string }>;
  setIntroStatus(input: { rowId: string; status: IntroStatus }): Promise<void>;
}

export type CrmRow = IntroLogInput & { rowId: string };

export type FakeCrm = CrmPort & { readonly rows: readonly CrmRow[] };

export function createFakeCrm(): FakeCrm {
  const rows: CrmRow[] = [];

  return {
    rows,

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
  };
}
