export type Migration = { id: number; sql: string };

export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    sql: `
      CREATE TABLE contacts (
        id TEXT NOT NULL,
        owner_uid TEXT NOT NULL,
        name TEXT NOT NULL,
        company TEXT NOT NULL,
        telegram_handle TEXT,
        email TEXT,
        dossier_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_uid, id)
      );
      CREATE INDEX contacts_owner_handle ON contacts (owner_uid, telegram_handle);

      CREATE TABLE intros (
        id TEXT PRIMARY KEY,
        requester_uid TEXT NOT NULL,
        person_a_json TEXT NOT NULL,
        person_b_json TEXT NOT NULL,
        context TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PENDING_OPT_IN', 'CONNECTED', 'DECLINED')),
        telegram_message_id INTEGER,
        notion_row_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX intros_requester_status ON intros (requester_uid, status);
    `,
  },
];
