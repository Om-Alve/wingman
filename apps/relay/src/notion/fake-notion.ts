import type { Fetch } from "../ports/fetch";
import { NOTION_API_URL } from "../ports/notion-api";

type Block = { id: string; type: string; text: string };

type Page = { id: string; title: string; url: string; children: Block[] };

export type FakeNotionCall = { method: string; path: string; body: unknown };

// A Notion workspace in memory, for tests: the sign-in endpoints, and enough of pages, blocks,
// and databases for the relay to set a wearer up and read and write their records.
export type FakeNotion = {
  fetchImpl: Fetch;
  calls: FakeNotionCall[];
  // The code Notion would send the browser back with.
  code: string;
  pages(): Page[];
  page(title: string): Page | undefined;
  // Stops accepting every access token given so far, as Notion does when one runs out.
  expireAccessTokens(): void;
  // Stops accepting every refresh token too, as when the wearer removes the connection in Notion.
  revokeAll(): void;
  revoked: string[];
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const contentOf = (richText: unknown): string =>
  Array.isArray(richText)
    ? richText.map((part: { text?: { content?: string } }) => part.text?.content ?? "").join("")
    : "";

export function createFakeNotion(workspaceName = "Ada's Notion"): FakeNotion {
  const calls: FakeNotionCall[] = [];
  const pages = new Map<string, Page>();
  const databases = new Map<string, string>();
  const dataSources = new Map<string, Set<string>>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  const revoked: string[] = [];
  const code = "code_1";
  let ids = 0;
  let grants = 0;

  const newId = (kind: string) => `${kind}_${++ids}`;

  const grant = () => {
    grants += 1;
    access.add(`at_${grants}`);
    refresh.add(`rt_${grants}`);
    return {
      access_token: `at_${grants}`,
      refresh_token: `rt_${grants}`,
      workspace_name: workspaceName,
      bot_id: "bot_1",
    };
  };

  const makePage = (title: string, children: Block[] = []): Page => {
    const id = newId("page");
    const made = { id, title, url: `https://www.notion.so/${id}`, children };
    pages.set(id, made);
    return made;
  };

  const blocksOf = (children: unknown): Block[] =>
    (Array.isArray(children) ? children : []).map((child: Record<string, unknown>) => {
      const type = String(child.type);
      const content = child[type] as { rich_text?: unknown } | undefined;
      return { id: newId("block"), type, text: contentOf(content?.rich_text) };
    });

  const pageObject = ({ id, title, url }: Page) => ({
    object: "page",
    id,
    url,
    properties: { title: { type: "title", title: [{ plain_text: title }] } },
  });

  const blockObject = ({ id, type, text }: Block) => ({
    object: "block",
    id,
    type,
    has_children: false,
    [type]: type.startsWith("child_") ? { title: text } : { rich_text: [{ plain_text: text }] },
  });

  function oauth(path: string, body: Record<string, unknown>): Response {
    if (path === "/oauth/revoke") {
      revoked.push(String(body.token));
      return json({});
    }
    if (body.grant_type === "authorization_code") {
      return body.code === code ? json(grant()) : json({ error: "invalid_grant" }, 400);
    }
    const spent = String(body.refresh_token);
    if (!refresh.delete(spent)) return json({ error: "invalid_grant" }, 400);
    return json(grant());
  }

  function api(method: string, path: string, body: Record<string, unknown>): Response {
    const [, kind, id, rest] = path.split("?")[0]?.split("/") ?? [];
    if (method === "POST" && kind === "search") {
      const found = [...pages.values()].filter((page) => page.title.includes(String(body.query)));
      return json({ object: "list", results: found.map(pageObject) });
    }
    if (method === "POST" && kind === "pages") {
      const parent = body.parent as { page_id?: string; data_source_id?: string };
      const properties = body.properties as Record<string, { title?: unknown }>;
      const title = contentOf((properties.title ?? properties.Name)?.title);
      const made = makePage(title, blocksOf(body.children));
      if (parent.page_id !== undefined) {
        pages.get(parent.page_id)?.children.push({ id: made.id, type: "child_page", text: title });
      }
      return json(pageObject(made));
    }
    if (method === "GET" && kind === "pages") {
      const found = pages.get(String(id));
      return found === undefined
        ? json({ code: "object_not_found" }, 404)
        : json(pageObject(found));
    }
    if (kind === "blocks" && rest === "children") {
      const found = pages.get(String(id));
      if (found === undefined) return json({ code: "object_not_found" }, 404);
      if (method === "PATCH") found.children.push(...blocksOf(body.children));
      return json({
        object: "list",
        results: found.children.map(blockObject),
        has_more: false,
        next_cursor: null,
      });
    }
    if (method === "POST" && kind === "databases") {
      const databaseId = newId("db");
      const dataSourceId = newId("ds");
      const initial = body.initial_data_source as { properties: object };
      databases.set(databaseId, dataSourceId);
      dataSources.set(dataSourceId, new Set(Object.keys(initial.properties)));
      const parent = body.parent as { page_id: string };
      pages
        .get(parent.page_id)
        ?.children.push({ id: databaseId, type: "child_database", text: contentOf(body.title) });
      return json({ object: "database", id: databaseId, data_sources: [{ id: dataSourceId }] });
    }
    if (method === "GET" && kind === "databases") {
      return json({ object: "database", id, data_sources: [{ id: databases.get(String(id)) }] });
    }
    if (kind === "data_sources" && rest === undefined) {
      const names = dataSources.get(String(id));
      if (names === undefined) return json({ code: "object_not_found" }, 404);
      if (method === "PATCH") {
        for (const name of Object.keys(body.properties as object)) names.add(name);
      }
      const properties = Object.fromEntries([...names].map((name) => [name, { name }]));
      return json({ object: "data_source", properties });
    }
    if (method === "POST" && kind === "data_sources" && rest === "query") {
      return json({ object: "list", results: [] });
    }
    return json({ code: "invalid_request_url" }, 400);
  }

  const fetchImpl: Fetch = async (url, init) => {
    const path = url.slice(NOTION_API_URL.length);
    const method = init.method ?? "GET";
    const body = init.body === undefined || init.body === null ? {} : JSON.parse(String(init.body));
    calls.push({ method, path, body });
    if (path.startsWith("/oauth/")) return oauth(path, body);
    const token = new Headers(init.headers).get("Authorization")?.replace("Bearer ", "") ?? "";
    if (!access.has(token)) return json({ code: "unauthorized" }, 401);
    return api(method, path, body);
  };

  return {
    fetchImpl,
    calls,
    code,
    revoked,
    pages: () => [...pages.values()],
    page: (title) => [...pages.values()].find((page) => page.title === title),
    expireAccessTokens: () => access.clear(),
    revokeAll: () => {
      access.clear();
      refresh.clear();
    },
  };
}
