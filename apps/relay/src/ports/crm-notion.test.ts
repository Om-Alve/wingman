import type { Debrief } from "@backchannel/shared";
import { beforeEach, describe, expect, test } from "vitest";
import type { SaveConversationInput, UpsertPersonInput } from "./crm";
import {
  appendNote,
  CONVERSATION_MAX_BLOCKS,
  conversationBlocks,
  createNotionCrm,
  richText,
} from "./crm-notion";
import type { Fetch } from "./fetch";
import { NOTION_API_URL } from "./notion-api";

const TOKEN = "ntn_secret_token_value";
const CONVERSATIONS = "11111111-1111-1111-1111-111111111111";
const PEOPLE = "22222222-2222-2222-2222-222222222222";
const PLAYBOOK = "33333333-3333-3333-3333-333333333333";
const PAGE = "44444444-4444-4444-4444-444444444444";
const PERSON = "55555555-5555-5555-5555-555555555555";

type Sent = { method: string; path: string; body: unknown };

let sent: Sent[];
let answers: Array<unknown | Response>;

const fetchImpl: Fetch = async (url, init) => {
  sent.push({
    method: String(init.method),
    path: url.slice(NOTION_API_URL.length),
    body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
  });
  const answer = answers.shift();
  if (answer === undefined) throw new Error(`no scripted answer for ${init.method} ${url}`);
  return answer instanceof Response ? answer : new Response(JSON.stringify(answer));
};

function bodyAt(index: number): { children: unknown[]; properties: object } {
  const request = sent[index];
  if (request === undefined) throw new Error(`no request ${index}`);
  return request.body as { children: unknown[]; properties: object };
}

const crm = () =>
  createNotionCrm({
    token: TOKEN,
    fetchImpl,
    conversationsDataSourceId: CONVERSATIONS,
    peopleDataSourceId: PEOPLE,
    playbookPageId: PLAYBOOK,
    testPrefix: "",
  });

const ALLOWED_PATHS = [
  "/pages",
  `/pages/${PERSON}`,
  `/data_sources/${PEOPLE}/query`,
  `/blocks/${PAGE}/children`,
  `/blocks/${PLAYBOOK}/children`,
  `/blocks/${PERSON}/children`,
];

beforeEach(() => {
  sent = [];
  answers = [];
});

const DEBRIEF: Debrief = {
  conversationId: "conv-1",
  outcome: "progress",
  recap: "Tim asked for the link.",
  wentWell: ["Led with StudyLoop"],
  improve: ["Ask who decides"],
  commitments: [
    { owner: "me", text: "Send the link" },
    { owner: "them", text: "Pass it on" },
  ],
  nextStep: "Send the link today",
  lessons: ["Name the decider early."],
};

const CONVERSATION: SaveConversationInput = {
  title: "Tim Cook - an internship",
  person: "Tim Cook",
  company: "Apple",
  goal: "an internship",
  outcome: "progress",
  dateIso: "2026-11-26T10:00:00+04:00",
  minutes: 4,
  debrief: DEBRIEF,
  turns: [
    { speaker: "me", text: "Hi Tim." },
    { speaker: "them", text: "Hello." },
    { speaker: "unknown", text: "Mm." },
  ],
};

const rt = (content: string) => [{ type: "text", text: { content } }];
const h2 = (content: string) => ({ type: "heading_2", heading_2: { rich_text: rt(content) } });
const p = (content: string) => ({ type: "paragraph", paragraph: { rich_text: rt(content) } });
const li = (content: string) => ({
  type: "bulleted_list_item",
  bulleted_list_item: { rich_text: rt(content) },
});

const turns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ speaker: "me" as const, text: `Turn ${index}` }));

// Recap, Went well, Do differently, Promised (two lines), Next step, Lessons, Transcript.
const HEAD_BLOCKS = 14;

describe("saveConversation", () => {
  test("creates one page in the Conversations data source with its properties and body", async () => {
    answers = [{ object: "page", id: PAGE, url: "https://www.notion.so/Tim-4444" }];
    expect(await crm().saveConversation(CONVERSATION)).toEqual({
      pageId: PAGE,
      url: "https://www.notion.so/Tim-4444",
    });
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/pages",
        body: {
          parent: { type: "data_source_id", data_source_id: CONVERSATIONS },
          properties: {
            Name: { title: rt("Tim Cook - an internship") },
            Person: { rich_text: rt("Tim Cook") },
            Company: { rich_text: rt("Apple") },
            Goal: { rich_text: rt("an internship") },
            Outcome: { select: { name: "Progress" } },
            Date: { date: { start: "2026-11-26T10:00:00+04:00" } },
            Minutes: { number: 4 },
          },
          children: [
            h2("Recap"),
            p("Tim asked for the link."),
            h2("Went well"),
            li("Led with StudyLoop"),
            h2("Do differently"),
            li("Ask who decides"),
            h2("Promised"),
            li("Me: Send the link"),
            li("Them: Pass it on"),
            h2("Next step"),
            p("Send the link today"),
            h2("Lessons"),
            li("Name the decider early."),
            h2("Transcript"),
            p("Me: Hi Tim."),
            p("Them: Hello."),
            p("?: Mm."),
          ],
        },
      },
    ]);
  });

  test("empty sections are left out", () => {
    expect(
      conversationBlocks({
        ...CONVERSATION,
        debrief: {
          ...DEBRIEF,
          wentWell: [],
          improve: [],
          commitments: [],
          nextStep: "",
          lessons: [],
        },
        turns: [],
      }),
    ).toEqual([h2("Recap"), p("Tim asked for the link."), h2("Transcript")]);
  });

  test("100 blocks go in the create request alone", async () => {
    answers = [{ id: PAGE, url: null }];
    await crm().saveConversation({ ...CONVERSATION, turns: turns(100 - HEAD_BLOCKS) });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /pages"]);
    expect(bodyAt(0).children).toHaveLength(100);
  });

  test("the 101st block is appended in a second request, in order", async () => {
    answers = [{ id: PAGE, url: null }, { results: [] }];
    await crm().saveConversation({ ...CONVERSATION, turns: turns(101 - HEAD_BLOCKS) });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /pages",
      `PATCH /blocks/${PAGE}/children`,
    ]);
    expect(bodyAt(0).children.at(-1)).toEqual(p("Me: Turn 85"));
    expect(sent[1]?.body).toEqual({ children: [p("Me: Turn 86")] });
  });

  test("a page of exactly the block cap keeps every turn in three requests", async () => {
    answers = [{ id: PAGE, url: null }, { results: [] }, { results: [] }];
    await crm().saveConversation({
      ...CONVERSATION,
      turns: turns(CONVERSATION_MAX_BLOCKS - HEAD_BLOCKS),
    });
    const children = sent.flatMap((request) => (request.body as { children: unknown[] }).children);
    expect(
      sent.map((request) => (request.body as { children: unknown[] }).children.length),
    ).toEqual([100, 100, 100]);
    expect(children.at(-1)).toEqual(p(`Me: Turn ${CONVERSATION_MAX_BLOCKS - HEAD_BLOCKS - 1}`));
  });

  test("one turn past the block cap cuts the transcript with a line saying how many were left out", () => {
    const blocks = conversationBlocks({
      ...CONVERSATION,
      turns: turns(CONVERSATION_MAX_BLOCKS - HEAD_BLOCKS + 1),
    });
    expect(blocks).toHaveLength(CONVERSATION_MAX_BLOCKS);
    expect(blocks.slice(-2)).toEqual([p("Me: Turn 284"), p("2 more turns omitted.")]);
  });

  test("a turn longer than one rich text item is split, never cut", () => {
    const blocks = conversationBlocks({
      ...CONVERSATION,
      turns: [{ speaker: "them", text: "x".repeat(2_000) }],
    });
    expect(blocks.at(-1)).toEqual({
      type: "paragraph",
      paragraph: {
        rich_text: [
          { type: "text", text: { content: `Them: ${"x".repeat(1_994)}` } },
          { type: "text", text: { content: "xxxxxx" } },
        ],
      },
    });
  });
});

describe("richText", () => {
  test.each([
    [0, []],
    [2_000, [2_000]],
    [2_001, [2_000, 1]],
  ])("%i characters make items of %j", (length, sizes) => {
    expect(richText("y".repeat(length)).map((part) => part.text.content.length)).toEqual(sizes);
  });

  test("stops at 100 items", () => {
    expect(richText("z".repeat(2_000 * 100 + 5))).toHaveLength(100);
  });
});

describe("upsertPerson", () => {
  const INPUT: UpsertPersonInput = {
    name: "Tim Cook",
    company: "Apple",
    headline: "CEO of Apple",
    linkedinUrl: "https://www.linkedin.com/in/tim",
    lastMetIso: "2026-11-26T10:00:00+04:00",
    note: "Asked for the StudyLoop link.",
    conversationPageId: null,
  };

  const QUERY = {
    method: "POST",
    path: `/data_sources/${PEOPLE}/query`,
    body: {
      filter: {
        and: [
          { property: "Name", title: { equals: "Tim Cook" } },
          { property: "Company", rich_text: { equals: "Apple" } },
        ],
      },
      page_size: 1,
    },
  };

  test("a person found by name and company gets the note appended on a dated line", async () => {
    answers = [
      {
        results: [
          {
            object: "page",
            id: PERSON,
            url: "https://www.notion.so/Tim-5555",
            properties: {
              Notes: {
                type: "rich_text",
                rich_text: [{ plain_text: "Nov 2: Met at WWDC." }],
              },
            },
          },
        ],
      },
      { object: "page", id: PERSON },
    ];
    expect(await crm().upsertPerson(INPUT)).toEqual({
      pageId: PERSON,
      url: "https://www.notion.so/Tim-5555",
    });
    expect(sent).toEqual([
      QUERY,
      {
        method: "PATCH",
        path: `/pages/${PERSON}`,
        body: {
          properties: {
            Company: { rich_text: rt("Apple") },
            Headline: { rich_text: rt("CEO of Apple") },
            LinkedIn: { url: "https://www.linkedin.com/in/tim" },
            "Last Met": { date: { start: "2026-11-26T10:00:00+04:00" } },
            Notes: { rich_text: rt("Nov 2: Met at WWDC.\nNov 26: Asked for the StudyLoop link.") },
          },
        },
      },
    ]);
  });

  test("a person not found is created in the People data source", async () => {
    answers = [{ results: [] }, { object: "page", id: PERSON, url: "https://www.notion.so/p" }];
    expect(await crm().upsertPerson({ ...INPUT, linkedinUrl: null })).toEqual({
      pageId: PERSON,
      url: "https://www.notion.so/p",
    });
    expect(sent).toEqual([
      QUERY,
      {
        method: "POST",
        path: "/pages",
        body: {
          parent: { type: "data_source_id", data_source_id: PEOPLE },
          properties: {
            Name: { title: rt("Tim Cook") },
            Company: { rich_text: rt("Apple") },
            Headline: { rich_text: rt("CEO of Apple") },
            LinkedIn: { url: null },
            "Last Met": { date: { start: "2026-11-26T10:00:00+04:00" } },
            Notes: { rich_text: rt("Nov 26: Asked for the StudyLoop link.") },
          },
        },
      },
    ]);
  });

  test("with no company the query matches the name alone and leaves Company untouched", async () => {
    answers = [{ results: [{ id: PERSON, properties: {} }] }, { id: PERSON }];
    await crm().upsertPerson({ ...INPUT, company: "" });
    expect(sent[0]?.body).toEqual({
      filter: { property: "Name", title: { equals: "Tim Cook" } },
      page_size: 1,
    });
    expect(Object.keys(bodyAt(1).properties)).toEqual([
      "Headline",
      "LinkedIn",
      "Last Met",
      "Notes",
    ]);
  });

  test("the saved conversation is linked from the person's page as a dated mention", async () => {
    answers = [{ results: [] }, { id: PERSON, url: null }, { results: [] }];
    await crm().upsertPerson({ ...INPUT, conversationPageId: PAGE });
    expect(sent[2]).toEqual({
      method: "PATCH",
      path: `/blocks/${PERSON}/children`,
      body: {
        children: [
          {
            type: "bulleted_list_item",
            bulleted_list_item: {
              rich_text: [
                { type: "text", text: { content: "Nov 26: " } },
                { type: "mention", mention: { type: "page", page: { id: PAGE } } },
              ],
            },
          },
        ],
      },
    });
  });

  test("a person found again gets the new conversation linked below the earlier ones", async () => {
    answers = [{ results: [{ id: PERSON, properties: {} }] }, { id: PERSON }, { results: [] }];
    await crm().upsertPerson({ ...INPUT, conversationPageId: PAGE });
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `POST /data_sources/${PEOPLE}/query`,
      `PATCH /pages/${PERSON}`,
      `PATCH /blocks/${PERSON}/children`,
    ]);
  });

  test("appendNote drops the oldest lines to stay within one rich text item", () => {
    const old = Array.from({ length: 30 }, (_, index) => `Nov ${index}: ${"n".repeat(90)}`);
    const notes = appendNote(old.join("\n"), "Nov 26: newest");
    expect(notes.length).toBeLessThanOrEqual(2_000);
    expect(notes.split("\n").at(-1)).toBe("Nov 26: newest");
    expect(notes.split("\n")[0]).toBe(`Nov 10: ${"n".repeat(90)}`);
    expect(appendNote("", "x".repeat(2_500))).toHaveLength(2_000);
  });
});

describe("addLessons", () => {
  test("appends one dated bullet per lesson to the Playbook page", async () => {
    answers = [{ results: [] }];
    await crm().addLessons({
      lessons: ["Name the decider early.", "Bring numbers."],
      dateIso: "2026-11-26T10:00:00+04:00",
      about: "Tim Cook",
    });
    expect(sent).toEqual([
      {
        method: "PATCH",
        path: `/blocks/${PLAYBOOK}/children`,
        body: {
          children: [
            li("Nov 26 (Tim Cook): Name the decider early."),
            li("Nov 26 (Tim Cook): Bring numbers."),
          ],
        },
      },
    ]);
  });
});

describe("test prefix", () => {
  const prefixed = () =>
    createNotionCrm({
      token: TOKEN,
      fetchImpl,
      conversationsDataSourceId: CONVERSATIONS,
      peopleDataSourceId: PEOPLE,
      playbookPageId: PLAYBOOK,
      testPrefix: "[test] ",
    });

  test("goes in front of the conversation title, the person's name and lookup, and the playbook name", async () => {
    answers = [
      { id: PAGE, url: null },
      { results: [] },
      { id: PERSON, url: null },
      { results: [] },
    ];
    const writes = prefixed();
    await writes.saveConversation({ ...CONVERSATION, turns: [] });
    await writes.upsertPerson({
      name: "Tim Cook",
      company: "Apple",
      headline: "CEO of Apple",
      linkedinUrl: null,
      lastMetIso: "2026-11-26T10:00:00+04:00",
      note: "Asked for the link.",
      conversationPageId: null,
    });
    await writes.addLessons({
      lessons: ["Name the decider early."],
      dateIso: "2026-11-26T10:00:00+04:00",
      about: "Tim Cook",
    });
    const properties = (index: number) => bodyAt(index).properties as Record<string, unknown>;
    expect(properties(0).Name).toEqual({ title: rt("[test] Tim Cook - an internship") });
    expect(properties(0).Person).toEqual({ rich_text: rt("Tim Cook") });
    expect(sent[1]?.body).toEqual({
      filter: {
        and: [
          { property: "Name", title: { equals: "[test] Tim Cook" } },
          { property: "Company", rich_text: { equals: "Apple" } },
        ],
      },
      page_size: 1,
    });
    expect(properties(2).Name).toEqual({ title: rt("[test] Tim Cook") });
    expect(sent[3]?.body).toEqual({
      children: [li("Nov 26 ([test] Tim Cook): Name the decider early.")],
    });
  });
});

describe("errors and reach", () => {
  test("an API error becomes Notion: with the status and code, never the token", async () => {
    answers = [
      new Response(
        JSON.stringify({ object: "error", status: 400, code: "validation_error", message: TOKEN }),
        { status: 400 },
      ),
    ];
    const failure = await crm()
      .saveConversation(CONVERSATION)
      .catch((error: unknown) => error);
    expect(failure).toEqual(new Error("Notion: 400 validation_error"));
    expect(String((failure as Error).message)).not.toContain(TOKEN);
  });

  test("a network failure becomes Notion: request failed", async () => {
    const offline = createNotionCrm({
      token: TOKEN,
      fetchImpl: () => Promise.reject(new Error(`connect failed with ${TOKEN}`)),
      conversationsDataSourceId: CONVERSATIONS,
      peopleDataSourceId: PEOPLE,
      playbookPageId: PLAYBOOK,
      testPrefix: "",
    });
    await expect(
      offline.addLessons({ lessons: ["x"], dateIso: "2026-11-26", about: "y" }),
    ).rejects.toThrow(/^Notion: request failed$/);
  });

  test("an unexpected page shape is a Notion error", async () => {
    answers = [{ object: "page" }];
    await expect(crm().saveConversation(CONVERSATION)).rejects.toThrow(
      /^Notion: 200 with an unexpected page$/,
    );
  });

  test("every write reaches only the configured ids and the pages it created, never search", async () => {
    answers = [
      { id: PAGE, url: null },
      { results: [] },
      { results: [] },
      { results: [{ id: PERSON, properties: {} }] },
      { id: PERSON },
      { results: [] },
      { id: PERSON },
      { results: [] },
    ];
    const writes = crm();
    await writes.saveConversation({ ...CONVERSATION, turns: turns(250) });
    await writes.upsertPerson({
      name: "Tim Cook",
      company: "Apple",
      headline: "",
      linkedinUrl: null,
      lastMetIso: "2026-11-26",
      note: "n",
      conversationPageId: null,
    });
    await writes.upsertPerson({
      name: "Ada",
      company: "",
      headline: "",
      linkedinUrl: null,
      lastMetIso: "2026-11-26",
      note: "n",
      conversationPageId: null,
    });
    await writes.addLessons({ lessons: ["l"], dateIso: "2026-11-26", about: "Ada" });
    expect(sent.length).toBe(8);
    expect(sent.filter(({ path }) => !ALLOWED_PATHS.includes(path))).toEqual([]);
    expect(sent.some(({ path }) => path.startsWith("/search"))).toBe(false);
  });
});
