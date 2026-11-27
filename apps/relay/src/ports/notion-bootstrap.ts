import { z } from "zod";
import { listChildren, type NotionBlock, type NotionClient } from "./notion-api";

export const PLAYBOOK_TITLE = "Playbook";
export const CONVERSATIONS_TITLE = "Conversations";
export const PEOPLE_TITLE = "People";

export const PLAYBOOK_PREAMBLE =
  "Backchannel adds a dated lesson here after each conversation and reads them before each brief.";

export const OUTCOMES = ["Achieved", "Progress", "Missed", "Unclear"] as const;

export type NotionDatabaseIds = { databaseId: string; dataSourceId: string };

export type BootstrapResult = {
  created: string[];
  playbookPageId: string;
  conversations: NotionDatabaseIds;
  people: NotionDatabaseIds;
};

const CreatedSchema = z.object({ id: z.string() });

const DataSourceRefSchema = z.object({ id: z.string() });

const DataSourceSchema = z.object({ properties: z.record(z.string(), z.unknown()) });

const DatabaseSchema = z.object({
  id: z.string(),
  data_sources: z.tuple([DataSourceRefSchema], DataSourceRefSchema),
});

const text = (content: string) => [{ type: "text", text: { content } }];

const RICH_TEXT = { rich_text: {} };

export const CONVERSATIONS_PROPERTIES = {
  Name: { title: {} },
  Person: RICH_TEXT,
  Company: RICH_TEXT,
  Goal: RICH_TEXT,
  Outcome: { select: { options: OUTCOMES.map((name) => ({ name })) } },
  Date: { date: {} },
  Minutes: { number: { format: "number" } },
};

export const PEOPLE_PROPERTIES = {
  Name: { title: {} },
  Company: RICH_TEXT,
  Headline: RICH_TEXT,
  LinkedIn: { url: {} },
  "Last Met": { date: {} },
  Notes: RICH_TEXT,
  // The wearer types these in Notion. The relay never writes them.
  Role: RICH_TEXT,
  Email: { email: {} },
};

function databaseIds(response: unknown): NotionDatabaseIds {
  const parsed = DatabaseSchema.safeParse(response);
  if (!parsed.success) throw new Error("Notion: 200 with an unexpected database");
  const [dataSource] = parsed.data.data_sources;
  return { databaseId: parsed.data.id, dataSourceId: dataSource.id };
}

// Decides what exists by the parent page's direct children and their exact titles, so a second
// run finds everything the first one created and creates nothing.
export async function bootstrapNotion(
  client: NotionClient,
  parentPageId: string,
): Promise<BootstrapResult> {
  const children = await listChildren(client, parentPageId);
  const named = (type: NotionBlock["type"], title: string) =>
    children.find((block) => block.type === type && block.text === title);
  const created: string[] = [];

  async function playbook(): Promise<string> {
    const existing = named("child_page", PLAYBOOK_TITLE);
    if (existing !== undefined) return existing.id;
    const page = CreatedSchema.safeParse(
      await client.post("/pages", {
        parent: { type: "page_id", page_id: parentPageId },
        properties: { title: { title: text(PLAYBOOK_TITLE) } },
        children: [{ type: "paragraph", paragraph: { rich_text: text(PLAYBOOK_PREAMBLE) } }],
      }),
    );
    if (!page.success) throw new Error("Notion: 200 with an unexpected page");
    created.push(PLAYBOOK_TITLE);
    return page.data.id;
  }

  // A database made by an earlier version gets the properties added since, and keeps its own.
  async function addMissing(title: string, dataSourceId: string, properties: object) {
    const current = DataSourceSchema.safeParse(await client.get(`/data_sources/${dataSourceId}`));
    if (!current.success) throw new Error("Notion: 200 with an unexpected data source");
    const missing = Object.entries(properties).filter(
      ([name]) => !(name in current.data.properties),
    );
    if (missing.length === 0) return;
    await client.patch(`/data_sources/${dataSourceId}`, {
      properties: Object.fromEntries(missing),
    });
    created.push(`${title} properties ${missing.map(([name]) => name).join(" and ")}`);
  }

  async function database(
    title: string,
    properties: Record<string, object>,
  ): Promise<NotionDatabaseIds> {
    const existing = named("child_database", title);
    if (existing !== undefined) {
      const ids = databaseIds(await client.get(`/databases/${existing.id}`));
      await addMissing(title, ids.dataSourceId, properties);
      return ids;
    }
    const ids = databaseIds(
      await client.post("/databases", {
        parent: { type: "page_id", page_id: parentPageId },
        title: text(title),
        initial_data_source: { properties },
      }),
    );
    created.push(title);
    return ids;
  }

  const playbookPageId = await playbook();
  const conversations = await database(CONVERSATIONS_TITLE, CONVERSATIONS_PROPERTIES);
  const people = await database(PEOPLE_TITLE, PEOPLE_PROPERTIES);
  return { created, playbookPageId, conversations, people };
}

export function envLines({ playbookPageId, conversations, people }: BootstrapResult): string[] {
  return [
    `NOTION_PLAYBOOK_PAGE_ID=${playbookPageId}`,
    `NOTION_CONVERSATIONS_DB_ID=${conversations.databaseId}`,
    `NOTION_CONVERSATIONS_DATA_SOURCE_ID=${conversations.dataSourceId}`,
    `NOTION_PEOPLE_DB_ID=${people.databaseId}`,
    `NOTION_PEOPLE_DATA_SOURCE_ID=${people.dataSourceId}`,
  ];
}
