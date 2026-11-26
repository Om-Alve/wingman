import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import type { Fetch } from "./fetch";
import { NOTION_API_URL } from "./notion-api";
import { createNotionProfile, PROFILE_CACHE_MS } from "./profile-notion";

const TOKEN = "ntn_test_token";
const PROFILE = "11111111-1111-1111-1111-111111111111";
const PLAYBOOK = "22222222-2222-2222-2222-222222222222";

type Answer = unknown | Response;

function routedFetch(routes: Record<string, Answer[]>) {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    urls.push(url);
    inits.push(init);
    const path = url.slice(NOTION_API_URL.length);
    const answer = routes[path]?.shift();
    if (answer === undefined) throw new Error(`no scripted answer for ${path}`);
    return answer instanceof Response
      ? answer
      : new Response(JSON.stringify(answer), { status: 200 });
  };
  return {
    urls,
    inits,
    fetchImpl,
    paths: () => urls.map((url) => url.slice(NOTION_API_URL.length)),
  };
}

function block(id: string, type: string, text: string, hasChildren = false) {
  return {
    object: "block",
    id,
    type,
    has_children: hasChildren,
    in_trash: false,
    [type]: {
      rich_text: text === "" ? [] : [{ type: "text", plain_text: text }],
      color: "default",
    },
  };
}

function list(results: unknown[], nextCursor: string | null = null) {
  return {
    object: "list",
    type: "block",
    block: {},
    results,
    has_more: nextCursor !== null,
    next_cursor: nextCursor,
  };
}

const children = (id: string, cursor?: string) =>
  `/blocks/${id}/children?page_size=100${cursor === undefined ? "" : `&start_cursor=${cursor}`}`;

function titled(title: string) {
  return {
    object: "page",
    id: PROFILE,
    properties: {
      title: { id: "title", type: "title", title: [{ type: "text", plain_text: title }] },
    },
  };
}

function notionError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ object: "error", status, code, message }), { status });
}

let clock: Date;
let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  clock = new Date("2026-11-26T09:00:00.000Z");
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  warn.mockRestore();
});

function profileWith(
  fetch: ReturnType<typeof routedFetch>,
  {
    wearerName = null,
    playbookPageId = PLAYBOOK,
  }: { wearerName?: string | null; playbookPageId?: string | null } = {},
) {
  return createNotionProfile({
    token: TOKEN,
    profilePageId: PROFILE,
    playbookPageId,
    wearerName,
    fetchImpl: fetch.fetchImpl,
    now: () => clock,
  });
}

const WHO_I_AM_PAGE = [
  block("b1", "paragraph", "Backchannel reads this page before every brief."),
  block("b2", "heading_2", "Who I am"),
  block("b3", "paragraph", "Om Alve. AI Engineer at TurboML."),
  block("b4", "heading_2", "Skills"),
  block("b5", "bulleted_list_item", "Python, TypeScript, C."),
];

describe("createNotionProfile wearerProfile", () => {
  test("flattens each block type to one line, with a blank line before each heading", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [
        list([
          block("h1", "heading_1", "Om Alve"),
          block("p1", "paragraph", "AI engineer."),
          block("p2", "paragraph", ""),
          block("h2", "heading_2", "Projects"),
          block("b1", "bulleted_list_item", "smolGPT, a minimal GPT.", true),
          block("n1", "numbered_list_item", "First step."),
          block("n2", "numbered_list_item", "Second step."),
          block("t1", "to_do", "Ship the demo."),
          block("h3", "heading_3", "More"),
          block("q1", "quote", "Build things people use."),
          block("c1", "callout", "Open to internships."),
          block("tg", "toggle", "Details", true),
          {
            object: "block",
            id: "img",
            type: "image",
            has_children: false,
            image: { type: "external" },
          },
          {
            object: "block",
            id: "cp",
            type: "child_page",
            has_children: true,
            child_page: { title: "Notes" },
          },
          block("h4", "heading_4", "End"),
        ]),
      ],
      [children("b1")]: [list([block("b1a", "bulleted_list_item", "Trained on TinyStories.")])],
      [children("tg")]: [
        list([
          block("tg1", "paragraph", "Hidden detail."),
          block("tg2", "numbered_list_item", "Nested one."),
        ]),
      ],
    });
    const found = await profileWith(fetch, { wearerName: "Om" }).wearerProfile("demo");
    expect(found?.summary).toBe(
      [
        "Om Alve",
        "AI engineer.",
        "",
        "Projects",
        "- smolGPT, a minimal GPT.",
        "  - Trained on TinyStories.",
        "1. First step.",
        "2. Second step.",
        "- Ship the demo.",
        "",
        "More",
        "Build things people use.",
        "Open to internships.",
        "Details",
        "  Hidden detail.",
        "  1. Nested one.",
        "",
        "End",
      ].join("\n"),
    );
  });

  test("follows pagination and reads only the profile page's blocks", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [list([block("a", "paragraph", "Page one.")], "cursor-2")],
      [children(PROFILE, "cursor-2")]: [list([block("b", "paragraph", "Page two.")])],
    });
    const found = await profileWith(fetch, { wearerName: "Om" }).wearerProfile("demo");
    expect(found).toEqual({ name: "Om", summary: "Page one.\nPage two." });
    expect(fetch.paths()).toEqual([
      "/blocks/11111111-1111-1111-1111-111111111111/children?page_size=100",
      "/blocks/11111111-1111-1111-1111-111111111111/children?page_size=100&start_cursor=cursor-2",
    ]);
    expect(fetch.inits[0]).toEqual({
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN}`, "Notion-Version": "2026-03-11" },
    });
  });

  test("cuts the profile to 6000 characters on a line boundary", async () => {
    const line = "x".repeat(99);
    const fetch = routedFetch({
      [children(PROFILE)]: [
        list(Array.from({ length: 70 }, (_, i) => block(`p${i}`, "paragraph", `${i % 10}${line}`))),
      ],
    });
    const found = await profileWith(fetch, { wearerName: "Om" }).wearerProfile("demo");
    const lines = found?.summary.split("\n") ?? [];
    expect(lines).toHaveLength(59);
    expect(found?.summary).toHaveLength(5958);
    expect(lines.at(-1)).toBe(`8${line}`);
  });

  test("WEARER_NAME wins over the page", async () => {
    const fetch = routedFetch({ [children(PROFILE)]: [list(WHO_I_AM_PAGE)] });
    const found = await profileWith(fetch, { wearerName: "Omkar" }).wearerProfile("demo");
    expect(found?.name).toBe("Omkar");
  });

  test("without WEARER_NAME, the name is the lead of the first paragraph under Who I am", async () => {
    const fetch = routedFetch({ [children(PROFILE)]: [list(WHO_I_AM_PAGE)] });
    const found = await profileWith(fetch).wearerProfile("demo");
    expect(found).toEqual({
      name: "Om Alve",
      summary:
        "Backchannel reads this page before every brief.\n\nWho I am\nOm Alve. AI Engineer at TurboML.\n\nSkills\n- Python, TypeScript, C.",
    });
    expect(fetch.paths().some((path) => path.startsWith("/pages/"))).toBe(false);
  });

  test("a lead longer than four words falls back to the page title", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [
        list([
          block("h", "heading_2", "Who I am"),
          block("p", "paragraph", "I am an AI engineer who trains models. I live in Mumbai."),
        ]),
      ],
      [`/pages/${PROFILE}`]: [titled("Om's profile")],
    });
    expect((await profileWith(fetch).wearerProfile("demo"))?.name).toBe("Om's profile");
  });

  test("a page without a Who I am heading uses the page title", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [list([block("p", "paragraph", "Om Alve. AI engineer.")])],
      [`/pages/${PROFILE}`]: [titled("My profile")],
    });
    expect((await profileWith(fetch).wearerProfile("demo"))?.name).toBe("My profile");
  });

  test("an empty page gives no profile", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [list([block("p", "paragraph", ""), block("d", "divider", "")])],
    });
    expect(await profileWith(fetch).wearerProfile("demo")).toBe(null);
  });
});

describe("createNotionProfile playbook", () => {
  test("returns list items newest first, at most 20", async () => {
    const items = Array.from({ length: 25 }, (_, i) =>
      block(`l${i}`, i % 2 === 0 ? "bulleted_list_item" : "numbered_list_item", `Lesson ${i + 1}.`),
    );
    const fetch = routedFetch({
      [children(PLAYBOOK)]: [
        list([
          block("preamble", "paragraph", "Backchannel adds a dated lesson here."),
          ...items,
          block("h", "heading_2", "Old"),
        ]),
      ],
    });
    const lessons = await profileWith(fetch).playbook("demo");
    expect(lessons).toHaveLength(20);
    expect(lessons.slice(0, 3)).toEqual(["Lesson 25.", "Lesson 24.", "Lesson 23."]);
    expect(lessons.at(-1)).toBe("Lesson 6.");
  });

  test("with no playbook page, it is empty and nothing is requested", async () => {
    const fetch = routedFetch({});
    expect(await profileWith(fetch, { playbookPageId: null }).playbook("demo")).toEqual([]);
    expect(fetch.urls).toEqual([]);
  });
});

describe("createNotionProfile caching and errors", () => {
  test("a second read within 5 minutes is served from memory, and a later one refreshes", async () => {
    const fetch = routedFetch({
      [children(PLAYBOOK)]: [
        list([block("a", "bulleted_list_item", "Old lesson.")]),
        list([
          block("a", "bulleted_list_item", "Old lesson."),
          block("b", "bulleted_list_item", "New lesson."),
        ]),
      ],
    });
    const profile = profileWith(fetch);
    expect(await profile.playbook("demo")).toEqual(["Old lesson."]);
    clock = new Date(clock.getTime() + PROFILE_CACHE_MS - 1);
    expect(await profile.playbook("demo")).toEqual(["Old lesson."]);
    expect(fetch.urls).toHaveLength(1);
    clock = new Date(clock.getTime() + 1);
    expect(await profile.playbook("demo")).toEqual(["New lesson.", "Old lesson."]);
    expect(fetch.urls).toHaveLength(2);
  });

  test("invalidatePlaybook makes the next read fetch the page again, and leaves the profile cached", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [list(WHO_I_AM_PAGE)],
      [children(PLAYBOOK)]: [
        list([block("a", "bulleted_list_item", "Old lesson.")]),
        list([
          block("a", "bulleted_list_item", "Old lesson."),
          block("b", "bulleted_list_item", "Nov 26 (Tim Cook): New lesson."),
        ]),
      ],
    });
    const profile = profileWith(fetch);
    await profile.wearerProfile("demo");
    expect(await profile.playbook("demo")).toEqual(["Old lesson."]);
    profile.invalidatePlaybook();
    expect(await profile.playbook("demo")).toEqual([
      "Nov 26 (Tim Cook): New lesson.",
      "Old lesson.",
    ]);
    await profile.wearerProfile("demo");
    expect(fetch.paths()).toEqual([children(PROFILE), children(PLAYBOOK), children(PLAYBOOK)]);
  });

  test("a failed refresh returns the last good copy and logs once", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [
        list(WHO_I_AM_PAGE),
        notionError(503, "service_unavailable", "Notion is unavailable"),
        notionError(503, "service_unavailable", "Notion is unavailable"),
      ],
    });
    const profile = profileWith(fetch);
    const first = await profile.wearerProfile("demo");
    clock = new Date(clock.getTime() + PROFILE_CACHE_MS);
    expect(await profile.wearerProfile("demo")).toEqual(first);
    clock = new Date(clock.getTime() + PROFILE_CACHE_MS);
    expect(await profile.wearerProfile("demo")).toEqual(first);
    expect(first?.name).toBe("Om Alve");
    expect(warn.mock.calls).toEqual([
      [
        "[relay] notion profile refresh failed, using the last good copy: Notion: 503 service_unavailable",
      ],
    ]);
  });

  test("with nothing cached, a failure is thrown as Notion: with the status and code, never the token", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [notionError(401, "unauthorized", `API token ${TOKEN} is invalid.`)],
      [children(PLAYBOOK)]: [notionError(404, "object_not_found", "Could not find block")],
    });
    const profile = profileWith(fetch);
    const error = await profile.wearerProfile("demo").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Notion: 401 unauthorized");
    await expect(profile.playbook("demo")).rejects.toThrow(/^Notion: 404 object_not_found$/);
  });

  test("reading the profile and the playbook never calls the search endpoint", async () => {
    const fetch = routedFetch({
      [children(PROFILE)]: [list([block("p", "paragraph", "Om Alve. AI engineer.")])],
      [`/pages/${PROFILE}`]: [titled("My profile")],
      [children(PLAYBOOK)]: [list([block("l", "bulleted_list_item", "Lead with a project.")])],
    });
    const profile = profileWith(fetch);
    await profile.wearerProfile("demo");
    await profile.playbook("demo");
    expect(fetch.paths()).toEqual([
      "/blocks/11111111-1111-1111-1111-111111111111/children?page_size=100",
      "/pages/11111111-1111-1111-1111-111111111111",
      "/blocks/22222222-2222-2222-2222-222222222222/children?page_size=100",
    ]);
    expect(fetch.urls.every((url) => !url.includes("/search"))).toBe(true);
  });
});
