type Migration = { id: number; sql: string };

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
  {
    id: 2,
    sql: `
      CREATE TABLE users (
        uid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        telegram_user_id INTEGER UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE pairing_codes (
        code TEXT PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users (uid),
        expires_at TEXT NOT NULL,
        redeemed_at TEXT
      );
      CREATE INDEX pairing_codes_uid ON pairing_codes (uid);

      CREATE TABLE devices (
        token_hash TEXT PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users (uid),
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX devices_uid ON devices (uid);
    `,
  },
  {
    id: 3,
    sql: `
      CREATE TABLE plans (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        intro_id TEXT REFERENCES intros (id) ON DELETE CASCADE,
        plan_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        executed_at TEXT
      );
      CREATE INDEX plans_uid ON plans (uid);
    `,
  },
  {
    id: 4,
    sql: `
      CREATE TABLE telegram_chats (
        telegram_user_id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL,
        handle TEXT,
        first_name TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX telegram_chats_handle ON telegram_chats (handle) WHERE handle IS NOT NULL;
    `,
  },
  {
    id: 5,
    sql: "ALTER TABLE users ADD COLUMN telegram_handle TEXT;",
  },
  {
    id: 6,
    sql: "ALTER TABLE plans ADD COLUMN contact_id TEXT;",
  },
  {
    id: 7,
    sql: `
      CREATE TABLE briefs (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        brief_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX briefs_uid ON briefs (uid);
    `,
  },
  {
    id: 8,
    sql: `
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        person_name TEXT NOT NULL,
        company TEXT NOT NULL,
        goal TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('achieved', 'progress', 'missed', 'unclear')),
        at TEXT NOT NULL,
        minutes INTEGER NOT NULL,
        debrief_json TEXT NOT NULL,
        notion_url TEXT
      );
      CREATE INDEX conversations_uid_at ON conversations (uid, at);
    `,
  },
  {
    id: 9,
    // SQLite cannot drop a column that holds a foreign key, so plans is rebuilt without it.
    // A plan that belonged to the removed table cannot be executed any more, so it is not copied.
    sql: `
      CREATE TABLE plans_next (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        contact_id TEXT,
        plan_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        executed_at TEXT
      );
      INSERT INTO plans_next (id, uid, contact_id, plan_json, created_at, executed_at)
        SELECT id, uid, contact_id, plan_json, created_at, executed_at FROM plans
        WHERE intro_id IS NULL;
      DROP TABLE plans;
      ALTER TABLE plans_next RENAME TO plans;
      CREATE INDEX plans_uid ON plans (uid);
      DROP TABLE intros;
    `,
  },
  {
    id: 10,
    // The Telegram bot, the Mini App, and the follow-up plans are gone. Notion holds the
    // debrief, so a conversation row keeps only what the home screen lists.
    // SQLite cannot drop a UNIQUE column, so users is rebuilt. Devices and pairing codes refer to
    // it, so their checks wait for the commit, when the copied rows satisfy them again.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      DROP TABLE telegram_chats;
      DROP INDEX contacts_owner_handle;
      ALTER TABLE contacts DROP COLUMN telegram_handle;
      ALTER TABLE contacts DROP COLUMN email;
      UPDATE contacts SET dossier_json = json_set(
        json_remove(dossier_json, '$.telegramHandle', '$.email', '$.notionPageId'),
        '$.sources',
        json((SELECT json_group_array(value) FROM json_each(dossier_json, '$.sources')
          WHERE value <> 'telegram'))
      );
      CREATE TEMP TABLE users_kept AS SELECT uid, name, created_at FROM users;
      DROP TABLE users;
      CREATE TABLE users (
        uid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO users (uid, name, created_at) SELECT uid, name, created_at FROM users_kept;
      DROP TABLE users_kept;
      DELETE FROM plans WHERE json_extract(plan_json, '$.kind') <> 'DEBRIEF';
      ALTER TABLE plans DROP COLUMN contact_id;
      ALTER TABLE conversations DROP COLUMN minutes;
      ALTER TABLE conversations DROP COLUMN debrief_json;
      ALTER TABLE conversations DROP COLUMN notion_url;
    `,
  },
  {
    id: 11,
    // A relay with many wearers keeps what each one types about themselves, and the lessons of
    // a wearer who has no Notion playbook to write them to.
    sql: `
      ALTER TABLE users ADD COLUMN profile TEXT NOT NULL DEFAULT '';
      CREATE TABLE lessons (
        id INTEGER PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users (uid),
        line TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX lessons_uid ON lessons (uid, id);
    `,
  },
  {
    id: 12,
    // What each wearer has used of each daily allowance. A day is a UTC date.
    sql: `
      CREATE TABLE usage (
        uid TEXT NOT NULL,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL,
        PRIMARY KEY (uid, day, kind)
      );
      CREATE INDEX usage_day_kind ON usage (day, kind);
    `,
  },
  {
    id: 13,
    // A wearer's own Notion, connected by signing in to it. sealed is the connection encrypted
    // with SECRETS_KEY: its tokens and the pages the relay reads and writes. A state is the
    // one-time value a sign-in carries to Notion and back, kept as its hash.
    sql: `
      CREATE TABLE notion_connections (
        uid TEXT PRIMARY KEY REFERENCES users (uid),
        sealed TEXT NOT NULL,
        expired INTEGER NOT NULL DEFAULT 0,
        connected_at TEXT NOT NULL
      );
      CREATE TABLE notion_states (
        state_hash TEXT PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users (uid),
        expires_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 14,
    // The Telegram chat each wearer connected to the relay's bot, so their debriefs go there. A
    // code is the one-time value the connect link carries into the chat, kept as its hash.
    sql: `
      CREATE TABLE telegram_chats (
        uid TEXT PRIMARY KEY REFERENCES users (uid),
        chat_id TEXT NOT NULL,
        connected_at TEXT NOT NULL
      );
      CREATE TABLE telegram_codes (
        code_hash TEXT PRIMARY KEY,
        uid TEXT NOT NULL REFERENCES users (uid),
        expires_at TEXT NOT NULL
      );
    `,
  },
];
