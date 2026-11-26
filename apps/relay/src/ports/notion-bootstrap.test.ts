import { describe, expect, test } from "vitest";
import type { Fetch } from "./fetch";
import { createNotionClient, NOTION_API_URL } from "./notion-api";
import { bootstrapNotion, envLines } from "./notion-bootstrap";

const PARENT = "33333333-3333-3333-3333-333333333333";
const CHILDREN = `/blocks/${PARENT}/children?page_size=100`;

type Call = { method: string; path: string; body: unknown };

function scripted(answers: Record<string, unknown[]>) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    const path = url.slice(NOTION_API_URL.length);
    const method = init.method ?? "GET";
    calls.push({
      method,
      path,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const answer = answers[`${method} ${path}`]?.shift();
    if (answer === undefined) throw new Error(`no scripted answer for ${method} ${path}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return { calls, client: createNotionClient({ token: "ntn_test", fetchImpl }) };
}

const list = (results: unknown[]) => ({
  object: "list",
  results,
  has_more: false,
  next_cursor: null,
});

const child = (id: string, type: "child_page" | "child_database", title: string) => ({
  object: "block",
  id,
  type,
  has_children: true,
  [type]: { title },
});

const database = (id: string, dataSourceId: string) => ({
  object: "database",
  id,
  data_sources: [{ id: dataSourceId, name: "Data source" }],
});

describe("bootstrapNotion", () => {
  test("creates the playbook page and both databases under the parent when none exist", async () => {
    const { calls, client } = scripted({
      [`GET ${CHILDREN}`]: [list([child("profile", "child_page", "My profile")])],
      "POST /pages": [{ object: "page", id: "playbook-1" }],
      "POST /databases": [database("conv-db", "conv-ds"), database("people-db", "people-ds")],
    });
    const result = await bootstrapNotion(client, PARENT);
    expect(result).toEqual({
      created: ["Playbook", "Conversations", "People"],
      playbookPageId: "playbook-1",
      conversations: { databaseId: "conv-db", dataSourceId: "conv-ds" },
      people: { databaseId: "people-db", dataSourceId: "people-ds" },
    });
    expect(calls).toEqual([
      { method: "GET", path: CHILDREN, body: undefined },
      {
        method: "POST",
        path: "/pages",
        body: {
          parent: { type: "page_id", page_id: PARENT },
          properties: { title: { title: [{ type: "text", text: { content: "Playbook" } }] } },
          children: [
            {
              type: "paragraph",
              paragraph: {
                rich_text: [
                  {
                    type: "text",
                    text: {
                      content:
                        "Backchannel adds a dated lesson here after each conversation and reads them before each brief.",
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        method: "POST",
        path: "/databases",
        body: {
          parent: { type: "page_id", page_id: PARENT },
          title: [{ type: "text", text: { content: "Conversations" } }],
          initial_data_source: {
            properties: {
              Name: { title: {} },
              Person: { rich_text: {} },
              Company: { rich_text: {} },
              Goal: { rich_text: {} },
              Outcome: {
                select: {
                  options: [
                    { name: "Achieved" },
                    { name: "Progress" },
                    { name: "Missed" },
                    { name: "Unclear" },
                  ],
                },
              },
              Date: { date: {} },
              Minutes: { number: { format: "number" } },
            },
          },
        },
      },
      {
        method: "POST",
        path: "/databases",
        body: {
          parent: { type: "page_id", page_id: PARENT },
          title: [{ type: "text", text: { content: "People" } }],
          initial_data_source: {
            properties: {
              Name: { title: {} },
              Company: { rich_text: {} },
              Headline: { rich_text: {} },
              LinkedIn: { url: {} },
              "Last Met": { date: {} },
              Notes: { rich_text: {} },
            },
          },
        },
      },
    ]);
  });

  test("a second run finds everything by exact title and creates nothing", async () => {
    const { calls, client } = scripted({
      [`GET ${CHILDREN}`]: [
        list([
          child("profile", "child_page", "My profile"),
          child("playbook-1", "child_page", "Playbook"),
          child("conv-db", "child_database", "Conversations"),
          child("people-db", "child_database", "People"),
        ]),
      ],
      "GET /databases/conv-db": [database("conv-db", "conv-ds")],
      "GET /databases/people-db": [database("people-db", "people-ds")],
    });
    const result = await bootstrapNotion(client, PARENT);
    expect(result.created).toEqual([]);
    expect(envLines(result)).toEqual([
      "NOTION_PLAYBOOK_PAGE_ID=playbook-1",
      "NOTION_CONVERSATIONS_DB_ID=conv-db",
      "NOTION_CONVERSATIONS_DATA_SOURCE_ID=conv-ds",
      "NOTION_PEOPLE_DB_ID=people-db",
      "NOTION_PEOPLE_DATA_SOURCE_ID=people-ds",
    ]);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${CHILDREN}`,
      "GET /databases/conv-db",
      "GET /databases/people-db",
    ]);
  });

  test("a page titled differently does not count as the playbook", async () => {
    const { client } = scripted({
      [`GET ${CHILDREN}`]: [
        list([
          child("other", "child_page", "Playbook (old)"),
          child("conv-db", "child_database", "Conversations"),
          child("people-db", "child_database", "People"),
        ]),
      ],
      "POST /pages": [{ object: "page", id: "playbook-2" }],
      "GET /databases/conv-db": [database("conv-db", "conv-ds")],
      "GET /databases/people-db": [database("people-db", "people-ds")],
    });
    const result = await bootstrapNotion(client, PARENT);
    expect(result.created).toEqual(["Playbook"]);
    expect(result.playbookPageId).toBe("playbook-2");
  });
});
