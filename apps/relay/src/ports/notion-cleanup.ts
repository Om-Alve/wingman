import { z } from "zod";
import type { Fetch } from "./fetch";
import { createNotionClient, listChildren } from "./notion-api";

export type NotionCleanupOptions = {
  token: string;
  fetchImpl: Fetch;
  conversationsDataSourceId: string;
  peopleDataSourceId: string;
  playbookPageId: string;
  testPrefix: string;
};

export type CleanupCounts = { conversations: number; people: number; lessons: number };

export type NotionCleanup = () => Promise<CleanupCounts>;

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const LIST_ITEMS = new Set(["bulleted_list_item", "numbered_list_item"]);

const QuerySchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      properties: z.object({
        Name: z.object({ title: z.array(z.object({ plain_text: z.string() })) }),
      }),
    }),
  ),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
});

// Finds test pages by querying the two data sources by title, never by workspace search, and
// checks each title again before it touches the page.
export function createNotionCleanup(options: NotionCleanupOptions): NotionCleanup {
  const { conversationsDataSourceId, peopleDataSourceId, playbookPageId, testPrefix } = options;
  const client = createNotionClient(options);

  async function prefixedPages(dataSourceId: string): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = QuerySchema.safeParse(
        await client.post(`/data_sources/${dataSourceId}/query`, {
          filter: { property: "Name", title: { starts_with: testPrefix } },
          page_size: PAGE_SIZE,
          ...(cursor === null ? {} : { start_cursor: cursor }),
        }),
      );
      if (!query.success) throw new Error("Notion: 200 with an unexpected query result");
      for (const result of query.data.results) {
        const title = result.properties.Name.title.map((part) => part.plain_text).join("");
        if (title.startsWith(testPrefix)) ids.push(result.id);
      }
      if (!query.data.has_more || query.data.next_cursor === null) break;
      cursor = query.data.next_cursor;
    }
    return ids;
  }

  async function trash(dataSourceId: string): Promise<number> {
    const ids = await prefixedPages(dataSourceId);
    for (const id of ids) await client.patch(`/pages/${id}`, { in_trash: true });
    return ids.length;
  }

  return async () => {
    const conversations = await trash(conversationsDataSourceId);
    const people = await trash(peopleDataSourceId);
    const lines = (await listChildren(client, playbookPageId)).filter(
      (block) => LIST_ITEMS.has(block.type) && block.text.includes(`(${testPrefix}`),
    );
    for (const line of lines) await client.delete(`/blocks/${line.id}`);
    return { conversations, people, lessons: lines.length };
  };
}
