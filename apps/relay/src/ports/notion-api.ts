import { z } from "zod";
import type { Fetch } from "./fetch";

export const NOTION_API_URL = "https://api.notion.com/v1";
export const NOTION_VERSION = "2026-03-11";

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

export type NotionClient = {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
  patch(path: string, body: unknown): Promise<unknown>;
  delete(path: string): Promise<unknown>;
};

export type NotionBlock = { id: string; type: string; hasChildren: boolean; text: string };

const NotionErrorSchema = z.object({ code: z.string().regex(/^[a-z_]{1,64}$/) });

const RichTextSchema = z.array(z.object({ plain_text: z.string() }));

const BlockContentSchema = z.union([
  z.object({ rich_text: RichTextSchema }),
  z.object({ title: z.string() }),
]);

const BlockSchema = z
  .looseObject({ id: z.string(), type: z.string(), has_children: z.boolean().default(false) })
  .transform((block): NotionBlock => {
    const content = BlockContentSchema.safeParse(block[block.type]);
    const text = !content.success
      ? ""
      : "rich_text" in content.data
        ? content.data.rich_text.map((part) => part.plain_text).join("")
        : content.data.title;
    return { id: block.id, type: block.type, hasChildren: block.has_children, text: text.trim() };
  });

const BlockListSchema = z.object({
  results: z.array(z.unknown()),
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
});

const PageSchema = z.object({ properties: z.record(z.string(), z.unknown()) });

const TitlePropertySchema = z.object({ type: z.literal("title"), title: RichTextSchema });

// A token Notion can stop accepting, as one from a wearer's sign-in can. renew gets a new one
// and says whether it did; the request that was refused is then sent once more.
export type RenewableToken = { current(): string; renew(): Promise<boolean> };

// An integration token from .env is a string and never changes.
export type NotionToken = string | RenewableToken;

export function createNotionClient({
  token,
  fetchImpl,
}: {
  token: NotionToken;
  fetchImpl: Fetch;
}): NotionClient {
  const request = (method: string, path: string, body: unknown) =>
    fetchImpl(`${NOTION_API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${typeof token === "string" ? token : token.current()}`,
        "Notion-Version": NOTION_VERSION,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => {
      throw new Error("Notion: request failed");
    });

  async function send(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const first = await request(method, path, body);
    const renewed = first.status === 401 && typeof token !== "string" && (await token.renew());
    const response = renewed ? await request(method, path, body) : first;
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = NotionErrorSchema.safeParse(json);
      throw new Error(`Notion: ${response.status}${error.success ? ` ${error.data.code}` : ""}`);
    }
    return json;
  }
  return {
    get: (path) => send("GET", path),
    post: (path, body) => send("POST", path, body),
    patch: (path, body) => send("PATCH", path, body),
    delete: (path) => send("DELETE", path),
  };
}

export async function listChildren(client: NotionClient, blockId: string): Promise<NotionBlock[]> {
  const blocks: NotionBlock[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
    if (cursor !== null) query.set("start_cursor", cursor);
    const list = BlockListSchema.safeParse(
      await client.get(`/blocks/${blockId}/children?${query.toString()}`),
    );
    if (!list.success) throw new Error("Notion: 200 with an unexpected block list");
    for (const result of list.data.results) {
      const block = BlockSchema.safeParse(result);
      if (block.success) blocks.push(block.data);
    }
    if (!list.data.has_more || list.data.next_cursor === null) break;
    cursor = list.data.next_cursor;
  }
  return blocks;
}

export async function pageTitle(client: NotionClient, pageId: string): Promise<string> {
  const page = PageSchema.safeParse(await client.get(`/pages/${pageId}`));
  if (!page.success) throw new Error("Notion: 200 with an unexpected page");
  for (const property of Object.values(page.data.properties)) {
    const title = TitlePropertySchema.safeParse(property);
    if (title.success)
      return title.data.title
        .map((part) => part.plain_text)
        .join("")
        .trim();
  }
  return "";
}
