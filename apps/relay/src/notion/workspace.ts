import { z } from "zod";
import { listChildren, type NotionClient } from "../ports/notion-api";
import { bootstrapNotion } from "../ports/notion-bootstrap";

export const ROOT_TITLE = "Wingman";
export const PROFILE_TITLE = "About me";

// What the relay reads and writes in a wearer's Notion: the page that describes them, and what
// notion:bootstrap makes, all under one page named Wingman.
export type NotionWorkspace = {
  profilePageId: string;
  profileUrl: string;
  playbookPageId: string;
  conversationsDataSourceId: string;
  peopleDataSourceId: string;
};

const TEXT_CHARS = 2_000;
const PARAGRAPHS_MAX = 100;

const PageSchema = z.object({ id: z.string(), url: z.url() });

const RichTextSchema = z.array(z.object({ plain_text: z.string() }));

const FoundPageSchema = z.object({
  id: z.string(),
  properties: z.record(z.string(), z.unknown()),
});

const SearchSchema = z.object({ results: z.array(z.unknown()) });

const text = (content: string) => [{ type: "text", text: { content } }];

function titleOf(properties: Record<string, unknown>): string {
  for (const property of Object.values(properties)) {
    const title = z.object({ type: z.literal("title"), title: RichTextSchema }).safeParse(property);
    if (title.success)
      return title.data.title
        .map((part) => part.plain_text)
        .join("")
        .trim();
  }
  return "";
}

function page(response: unknown): z.infer<typeof PageSchema> {
  const parsed = PageSchema.safeParse(response);
  if (!parsed.success) throw new Error("Notion: 200 with an unexpected page");
  return parsed.data;
}

// A page named Wingman that the wearer shared, such as the one an earlier sign-in made, is used
// again. Otherwise one is made in their private pages, which a public integration may do.
async function rootPageId(client: NotionClient): Promise<string> {
  const search = SearchSchema.safeParse(
    await client.post("/search", {
      query: ROOT_TITLE,
      filter: { property: "object", value: "page" },
    }),
  );
  if (!search.success) throw new Error("Notion: 200 with an unexpected search");
  for (const result of search.data.results) {
    const found = FoundPageSchema.safeParse(result);
    if (found.success && titleOf(found.data.properties) === ROOT_TITLE) return found.data.id;
  }
  const created = await client.post("/pages", {
    parent: { type: "workspace", workspace: true },
    properties: { title: { title: text(ROOT_TITLE) } },
  });
  return page(created).id;
}

// One paragraph per line the wearer typed, each within what Notion takes in one piece of text.
export function profileParagraphs(typed: string): object[] {
  return typed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .flatMap((line) =>
      Array.from({ length: Math.ceil(line.length / TEXT_CHARS) }, (_, part) =>
        line.slice(part * TEXT_CHARS, (part + 1) * TEXT_CHARS),
      ),
    )
    .slice(0, PARAGRAPHS_MAX)
    .map((content) => ({ type: "paragraph", paragraph: { rich_text: text(content) } }));
}

// The page starts as what the wearer typed on the phone, and is theirs to edit from then on: a
// page that already exists is never written to.
async function profilePage(client: NotionClient, rootId: string, typed: string) {
  const children = await listChildren(client, rootId);
  const existing = children.find(
    (block) => block.type === "child_page" && block.text === PROFILE_TITLE,
  );
  if (existing !== undefined) return page(await client.get(`/pages/${existing.id}`));
  return page(
    await client.post("/pages", {
      parent: { type: "page_id", page_id: rootId },
      properties: { title: { title: text(PROFILE_TITLE) } },
      children: profileParagraphs(typed),
    }),
  );
}

// Finds or makes everything, so signing in a second time changes nothing.
export async function setUpWorkspace(
  client: NotionClient,
  typedProfile: string,
): Promise<NotionWorkspace> {
  const rootId = await rootPageId(client);
  const profile = await profilePage(client, rootId, typedProfile);
  const made = await bootstrapNotion(client, rootId);
  return {
    profilePageId: profile.id,
    profileUrl: profile.url,
    playbookPageId: made.playbookPageId,
    conversationsDataSourceId: made.conversations.dataSourceId,
    peopleDataSourceId: made.people.dataSourceId,
  };
}
