import { describe, expect, it } from "vitest";
import {
  createNotionReader,
  cutMidWord,
  datedLessons,
  expectedTranscript,
  playbookBullets,
  showsWrittenLesson,
} from "./loop-notion.mjs";

describe("expectedTranscript", () => {
  it("labels speaker 0 Me and joins a segment that leaves its turn open to the next", () => {
    expect(
      expectedTranscript([
        { speaker: 0, text: "Hi.", afterFrames: 1, turnEnd: true },
        { speaker: 0, text: "I build tools.", afterFrames: 2, turnEnd: true },
        { speaker: 1, text: "Speed is not a moat.", afterFrames: 3, turnEnd: false },
        { speaker: 1, text: "Talk to Priya.", afterFrames: 4, turnEnd: true },
      ]),
    ).toEqual(["Me: Hi.", "Me: I build tools.", "Them: Speed is not a moat. Talk to Priya."]);
  });
});

describe("playbookBullets", () => {
  it("joins wrapped lines and drops the ellipsis of a cut bullet", () => {
    expect(
      playbookBullets([
        "AVOID",
        "- Do not pitch",
        "FROM YOUR PLAYBOOK",
        "- Nov 26 ([test] Satya Nadella): Back a claim with data",
        "  from outside teams before you...",
        "- Ask one question first.",
        "Research: rich, 6 sources",
      ]),
    ).toEqual([
      "Nov 26 ([test] Satya Nadella): Back a claim with data from outside teams before you",
      "Ask one question first.",
    ]);
    expect(playbookBullets(["AVOID", "- Do not pitch", "Research: thin, 0 sources"])).toEqual([]);
  });
});

describe("showsWrittenLesson", () => {
  const written = ["Nov 26 ([test] Satya Nadella): Back a claim with data from outside teams."];

  it("matches the start of the written line or of its lesson, curly quotes aside", () => {
    expect(showsWrittenLesson("Nov 26 ([test] Satya Nadella): Back a claim with", written)).toBe(
      true,
    );
    expect(showsWrittenLesson("Back a claim with data", written)).toBe(true);
  });

  it("refuses a different lesson and a stub too short to tell", () => {
    expect(showsWrittenLesson("Lead with something you built.", written)).toBe(false);
    expect(showsWrittenLesson("Nov 26", written)).toBe(false);
  });
});

describe("createNotionReader", () => {
  it("queries a data source by title prefix and reads only the pages that query returned", async () => {
    const sent: string[] = [];
    const reader = createNotionReader({
      token: "ntn_test",
      conversationsDataSourceId: "conv-ds",
      peopleDataSourceId: "people-ds",
      playbookPageId: "playbook",
      fetchImpl: async (url, init) => {
        sent.push(
          `${init.method} ${url.replace("https://api.notion.com/v1", "")} ${init.body ?? ""}`,
        );
        const results = url.includes("/query")
          ? [
              {
                id: "p1",
                url: "https://www.notion.so/p1",
                properties: { Name: { type: "title", title: [{ plain_text: "[test] Satya" }] } },
              },
              {
                id: "p2",
                url: "https://www.notion.so/p2",
                properties: { Name: { type: "title", title: [{ plain_text: "Real page" }] } },
              },
            ]
          : [
              {
                id: "b1",
                type: "paragraph",
                paragraph: { rich_text: [{ plain_text: "Me: Hi." }] },
              },
              {
                id: "b2",
                type: "bulleted_list_item",
                bulleted_list_item: {
                  rich_text: [
                    { type: "text", plain_text: "Nov 27: " },
                    {
                      type: "mention",
                      plain_text: "[test] Satya",
                      mention: { page: { id: "p1" } },
                    },
                  ],
                },
              },
            ];
        return { ok: true, status: 200, json: async () => ({ results, has_more: false }) };
      },
    });
    const pages = await reader.prefixedPages("conversations", "[test] ");
    expect(pages.map((page) => page.title)).toEqual(["[test] Satya"]);
    expect(await reader.lines("p1")).toEqual([
      { id: "b1", type: "paragraph", text: "Me: Hi.", mentions: [] },
      { id: "b2", type: "bulleted_list_item", text: "Nov 27: [test] Satya", mentions: ["p1"] },
    ]);
    await expect(reader.lines("p2")).rejects.toThrow("the walk does not read page p2");
    expect(sent).toEqual([
      'POST /data_sources/conv-ds/query {"filter":{"property":"Name","title":{"starts_with":"[test] "}},"page_size":100}',
      "GET /blocks/p1/children?page_size=100 ",
    ]);
  });
});

describe("cutMidWord", () => {
  const SOURCES = [
    "Lead with failure data from outside teams.",
    "Satya questioned the three-team sample.",
  ];

  it("finds the line whose ellipsis cut a word, such as failur...", () => {
    expect(
      cutMidWord(
        [
          "- Lead with failure data...",
          "- Lead with failur...",
          "Satya questioned the three-team...",
          "No ellipsis here",
        ],
        SOURCES,
      ),
    ).toEqual(["- Lead with failur..."]);
  });

  it("counts words that are in no source as cut", () => {
    expect(cutMidWord(["Something else entirely..."], SOURCES)).toEqual([
      "Something else entirely...",
    ]);
  });
});

describe("datedLessons", () => {
  it("keeps only bullets that still carry a date and a name", () => {
    expect(
      datedLessons([
        "Nov 26 ([test] Satya Nadella): Lead with data",
        "Lead with data",
        "Nov is late",
      ]),
    ).toEqual(["Nov 26 ([test] Satya Nadella): Lead with data"]);
  });
});
