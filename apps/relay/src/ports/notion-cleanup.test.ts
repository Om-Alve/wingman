import { beforeEach, describe, expect, test } from "vitest";
import type { Fetch } from "./fetch";
import { NOTION_API_URL } from "./notion-api";
import { createNotionCleanup } from "./notion-cleanup";

const CONVERSATIONS = "11111111-1111-1111-1111-111111111111";
const PEOPLE = "22222222-2222-2222-2222-222222222222";
const PLAYBOOK = "33333333-3333-3333-3333-333333333333";

type Sent = { method: string; path: string; body: unknown };

let sent: Sent[];
let answers: unknown[];

const fetchImpl: Fetch = async (url, init) => {
  sent.push({
    method: String(init.method),
    path: url.slice(NOTION_API_URL.length),
    body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
  });
  const answer = answers.shift();
  if (answer === undefined) throw new Error(`no scripted answer for ${init.method} ${url}`);
  return new Response(JSON.stringify(answer));
};

const cleanup = createNotionCleanup({
  token: "ntn_test",
  fetchImpl,
  conversationsDataSourceId: CONVERSATIONS,
  peopleDataSourceId: PEOPLE,
  playbookPageId: PLAYBOOK,
  testPrefix: "[test] ",
});

const page = (id: string, title: string) => ({
  object: "page",
  id,
  properties: { Name: { type: "title", title: [{ plain_text: title }] } },
});

const item = (id: string, text: string, type = "bulleted_list_item") => ({
  object: "block",
  id,
  type,
  has_children: false,
  [type]: { rich_text: [{ plain_text: text }] },
});

const query = (cursor?: string) => ({
  filter: { property: "Name", title: { starts_with: "[test] " } },
  page_size: 100,
  ...(cursor === undefined ? {} : { start_cursor: cursor }),
});

const results = (pages: unknown[], next: string | null = null) => ({
  results: pages,
  has_more: next !== null,
  next_cursor: next,
});

beforeEach(() => {
  sent = [];
  answers = [];
});

describe("createNotionCleanup", () => {
  test("trashes prefixed pages in both data sources and deletes the playbook lines that name a prefixed person", async () => {
    answers = [
      results([page("c1", "[test] Satya Nadella - pitch")], "cursor-2"),
      results([page("c2", "[test] Tim Cook - internship"), page("c3", "Real talk [test] ")]),
      {},
      {},
      results([page("p1", "[test] Satya Nadella")]),
      {},
      results([
        item("b1", "Nov 26 ([test] Satya Nadella): Lead with data."),
        item("b2", "Nov 20 (Satya Nadella): A lesson of the wearer's own."),
        item("b3", "Nov 26 ([test] Satya Nadella): heading", "heading_2"),
        item("b4", "Nov 26 ([test] Satya Nadella): Numbered.", "numbered_list_item"),
      ]),
      {},
      {},
    ];
    expect(await cleanup()).toEqual({ conversations: 2, people: 1, lessons: 2 });
    expect(sent).toEqual([
      { method: "POST", path: `/data_sources/${CONVERSATIONS}/query`, body: query() },
      { method: "POST", path: `/data_sources/${CONVERSATIONS}/query`, body: query("cursor-2") },
      { method: "PATCH", path: "/pages/c1", body: { in_trash: true } },
      { method: "PATCH", path: "/pages/c2", body: { in_trash: true } },
      { method: "POST", path: `/data_sources/${PEOPLE}/query`, body: query() },
      { method: "PATCH", path: "/pages/p1", body: { in_trash: true } },
      { method: "GET", path: `/blocks/${PLAYBOOK}/children?page_size=100`, body: undefined },
      { method: "DELETE", path: "/blocks/b1", body: undefined },
      { method: "DELETE", path: "/blocks/b4", body: undefined },
    ]);
  });

  test("with nothing prefixed left it only reads, so a second run changes nothing", async () => {
    answers = [
      results([]),
      results([]),
      results([item("b2", "Nov 20 (Satya Nadella): A lesson of the wearer's own.")]),
    ];
    expect(await cleanup()).toEqual({ conversations: 0, people: 0, lessons: 0 });
    expect(sent.map(({ method }) => method)).toEqual(["POST", "POST", "GET"]);
    expect(sent.some(({ path }) => path.startsWith("/search"))).toBe(false);
  });

  test("an unexpected query answer stops it before any write", async () => {
    answers = [{ results: "nope" }];
    await expect(cleanup()).rejects.toThrow(/^Notion: 200 with an unexpected query result$/);
    expect(sent).toHaveLength(1);
  });
});
