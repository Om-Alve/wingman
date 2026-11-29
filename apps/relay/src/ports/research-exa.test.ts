import { describe, expect, test } from "vitest";
import type { Fetch } from "./fetch";
import { createExaResearch, EXA_SEARCH_URL, nameMatches, webQuery } from "./research-exa";

const API_KEY = "exa-test-key";
const NOW = new Date("2026-11-26T09:00:00.000Z");

type Call = { url: string; init: RequestInit };

function fakeFetch(...responses: Response[]) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ url, init });
    const response = responses.shift();
    if (response === undefined) throw new Error("no scripted response");
    return response;
  };
  return { calls, fetchImpl };
}

function results(...items: unknown[]): Response {
  return new Response(
    JSON.stringify({ requestId: "req_1", results: items, costDollars: { total: 0.007 } }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function exaWith(...responses: Response[]) {
  const fetch = fakeFetch(...responses);
  return {
    ...fetch,
    exa: createExaResearch({ apiKey: API_KEY, fetchImpl: fetch.fetchImpl, now: () => NOW }),
  };
}

function bodyOf(call: Call | undefined): unknown {
  return JSON.parse(String(call?.init.body));
}

type Kind = "people" | "posts" | "web";

function kindOf(body: unknown): Kind {
  if (typeof body !== "object" || body === null) return "web";
  if ("category" in body && body.category === "people") return "people";
  return "includeDomains" in body ? "posts" : "web";
}

function exaRouted(answers: Partial<Record<Kind, unknown[]>>) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ url, init });
    return results(...(answers[kindOf(bodyOf({ url, init }))] ?? []));
  };
  return { calls, exa: createExaResearch({ apiKey: API_KEY, fetchImpl, now: () => NOW }) };
}

const SATYA_PROFILE = {
  title: "Satya Nadella",
  url: "https://linkedin.com/in/satyanadella",
  publishedDate: "2026-11-20T15:00:55.000Z",
  text: [
    "# Satya Nadella",
    "",
    "Chairman and CEO at Microsoft",
    "",
    "Redmond, Washington, United States (US)",
    "",
    "500 connections • 12,312,369 followers",
    "",
    "## About",
    "",
    "Satya Nadella is the chairman and chief executive officer of [Microsoft](https://www.linkedin.com/company/microsoft).",
  ].join("\n"),
};

const RYAN_PROFILE = {
  title: "Ryan Nadel",
  url: "https://linkedin.com/in/ryannadel",
  text: "# Ryan Nadel\n\nPrincipal Product Manager at Microsoft",
};

describe("nameMatches", () => {
  test.each([
    ["Om Alve", "Om Alve", true],
    ["Om Alve", "om alve", true],
    ["Om Alve", "Om Malve", false],
    ["Om Alve", "Om Salve", false],
    ["Om Alve", "Injamamul Haque Alve", false],
    ["Om Alve", "Om Alve (He/Him)", false],
    ["Jose Garcia", "José García", true],
    ["José García", "Jose Garcia", true],
    ["Satya Nadella", "Satya Narayana Nadella", true],
    ["Satya Nadella", "Satya Narayana Nadella Jr", false],
    ["Satya Nadella", "Nadella", false],
    ["Conan O'Brien", "Conan OBrien", true],
    ["J.D. Meier", "JD Meier", true],
    ["Jean-Luc Picard", "Jean Luc Picard", true],
    ["Tim Cook", "Ryan Nadel", false],
    ["", "Tim Cook", false],
  ])("%s against %s is %s", (requested, candidate, expected) => {
    expect(nameMatches(requested, candidate)).toBe(expected);
  });
});

describe("webQuery", () => {
  test.each([
    [
      { name: "Tim Cook", company: "Apple", goal: "get an internship" },
      '"Tim Cook" Apple internship',
    ],
    [
      { name: "Satya Nadella", company: "Microsoft", goal: "pitch a developer tool for agents" },
      '"Satya Nadella" Microsoft pitch developer tool agents',
    ],
    [
      { name: "Elena Volkova", company: "", goal: "" },
      '"Elena Volkova" interview profile background',
    ],
    [
      { name: "Tim Cook", company: "Apple", goal: "talk to Tim about Apple" },
      '"Tim Cook" Apple talk',
    ],
  ])("%o builds %s", (input, expected) => {
    expect(webQuery(input)).toBe(expected);
  });
});

describe("createExaResearch person", () => {
  test("sends one people search with page text and the key in x-api-key", async () => {
    const { exa, calls } = exaWith(results(SATYA_PROFILE));
    await exa.person({ name: "Satya Nadella", company: "Microsoft" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(EXA_SEARCH_URL);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      "content-type": "application/json",
      "x-api-key": API_KEY,
    });
    expect(bodyOf(calls[0])).toEqual({
      query: "Satya Nadella Microsoft",
      category: "people",
      numResults: 5,
      contents: { text: { maxCharacters: 4000 } },
    });
  });

  test("returns the matching LinkedIn profile with its headline and plain text", async () => {
    const { exa } = exaWith(results(RYAN_PROFILE, SATYA_PROFILE));
    expect(await exa.person({ name: "Satya Nadella", company: "Microsoft" })).toEqual({
      headline: "Chairman and CEO at Microsoft",
      finding: {
        title: "Satya Nadella",
        url: "https://linkedin.com/in/satyanadella",
        text: "Chairman and CEO at Microsoft. Redmond, Washington, United States (US). About. Satya Nadella is the chairman and chief executive officer of Microsoft.",
        label: "LinkedIn",
      },
    });
  });

  test("prefers a linkedin.com/in/ profile among accepted results", async () => {
    const { exa } = exaWith(
      results(
        {
          title: "Satya Nadella",
          url: "https://crunchbase.com/person/satya",
          text: "CEO at Microsoft",
        },
        SATYA_PROFILE,
      ),
    );
    const found = await exa.person({ name: "Satya Nadella", company: "Microsoft" });
    expect(found?.finding.url).toBe("https://linkedin.com/in/satyanadella");
  });

  test("returns null when only similar names come back", async () => {
    const { exa } = exaWith(
      results(
        {
          title: "Om Malve",
          url: "https://linkedin.com/in/om-malve",
          text: "# Om Malve\n\nEngineer at TurboML",
        },
        { title: "Injamamul Haque Alve", url: "https://linkedin.com/in/iha", text: "TurboML" },
      ),
    );
    expect(await exa.person({ name: "Om Alve", company: "TurboML" })).toBe(null);
  });

  test("rejects the right name at the wrong company", async () => {
    const { exa } = exaWith(
      results({
        title: "Om Alve",
        url: "https://linkedin.com/in/om-alve",
        text: "# Om Alve\n\nAI Engineer at Puch AI",
      }),
    );
    expect(await exa.person({ name: "Om Alve", company: "Google" })).toBe(null);
  });

  test("with no company named, the query is the name and any matching name is accepted", async () => {
    const { exa, calls } = exaWith(
      results({
        title: "Om Alve",
        url: "https://linkedin.com/in/om-alve",
        text: "# Om Alve\n\nAI Engineer at Puch AI",
      }),
    );
    const found = await exa.person({ name: "Om Alve", company: "" });
    expect(bodyOf(calls[0])).toMatchObject({ query: "Om Alve" });
    expect(found?.headline).toBe("AI Engineer at Puch AI");
  });

  test("cuts a long headline back to the part that fits the brief's headline slot, with no ellipsis", async () => {
    const long =
      "Lead Like the Top 1% | Former Head Innovation Coach at Microsoft | Strategic Leadership in the Age of AI | Executive Coach";
    const { exa } = exaWith(
      results({
        title: "J.D. Meier",
        url: "https://www.linkedin.com/in/jdmeier",
        text: `# J.D. Meier\n\n${long}`,
      }),
    );
    const found = await exa.person({ name: "J.D. Meier", company: "" });
    expect(found?.headline).toBe(
      "Lead Like the Top 1% | Former Head Innovation Coach at Microsoft | Strategic Leadership in the Age of AI",
    );
  });

  test("a biography page without a headline line gives its first sentence without parentheses", async () => {
    const { exa } = exaWith(
      results({
        title: "Tim Cook",
        url: "https://apple.com/leadership/tim-cook",
        text: "# Tim Cook\n\n## About\n\nTimothy Donald Cook (born November 1, 1960) is executive chairman of Apple. He joined Apple in 1998.",
      }),
    );
    const found = await exa.person({ name: "Tim Cook", company: "Apple" });
    expect(found).toEqual({
      headline: "Timothy Donald Cook is executive chairman of Apple.",
      finding: {
        title: "Tim Cook",
        url: "https://apple.com/leadership/tim-cook",
        text: "About. Timothy Donald Cook (born November 1, 1960) is executive chairman of Apple. He joined Apple in 1998.",
        label: "apple.com",
      },
    });
  });

  test("drops results with an empty title or a non-http url", async () => {
    const { exa } = exaWith(
      results(
        { title: "  ", url: "https://linkedin.com/in/satyanadella", text: "Microsoft" },
        { title: "Satya Nadella", url: "ftp://linkedin.com/in/satyanadella", text: "Microsoft" },
        { title: "Satya Nadella", url: "not a url", text: "Microsoft" },
      ),
    );
    expect(await exa.person({ name: "Satya Nadella", company: "Microsoft" })).toBe(null);
  });
});

function post(slug: string, title: string, date: string | undefined, body: string) {
  const author = title.slice(title.lastIndexOf(" | ") + 3);
  return {
    title,
    url: `https://www.linkedin.com/posts/${slug}_activity-1-abcd`,
    ...(date === undefined ? {} : { publishedDate: `${date}T00:00:00.000Z` }),
    author,
    text: [
      `# ${title} · LinkedIn · ${date ?? ""}T00:00:00+00:00`,
      "",
      `**${author}**: Chairman and CEO at Microsoft.`,
      "",
      "---",
      "",
      body,
      "",
      "## Comments (10 shown of 407 reported)",
      "",
      "**Someone Else** · 2026-10-21T00:00:00+00:00 · 20 reactions",
      "> Great letter.",
    ].join("\n"),
  };
}

describe("createExaResearch posts", () => {
  const SINCE = "2026-08-28T09:00:00.000Z";

  test("sends the people search and one search over LinkedIn posts since the given date", async () => {
    const { exa, calls } = exaRouted({});
    await exa.posts({ name: "Satya Nadella", company: "Microsoft", sinceIso: SINCE });
    expect(calls.map(bodyOf)).toEqual([
      {
        query: "Satya Nadella Microsoft",
        category: "people",
        numResults: 5,
        contents: { text: { maxCharacters: 4000 } },
      },
      {
        query: "Satya Nadella Microsoft",
        includeDomains: ["linkedin.com/posts"],
        startPublishedDate: SINCE,
        numResults: 10,
        contents: { text: { maxCharacters: 2000 } },
      },
    ]);
  });

  test("person and posts for the same query share one people search", async () => {
    const { exa, calls } = exaRouted({ people: [SATYA_PROFILE] });
    const query = { name: "Satya Nadella", company: "Microsoft" };
    await Promise.all([exa.person(query), exa.posts({ ...query, sinceIso: SINCE })]);
    expect(calls.map((call) => kindOf(bodyOf(call)))).toEqual(["people", "posts"]);
  });

  test("keeps posts from the found profile's slug, newest first, at most four, with dated labels", async () => {
    const { exa } = exaRouted({
      people: [SATYA_PROFILE],
      posts: [
        post(
          "satyanadella",
          "Just wrapped our earnings call. | Satya Nadella",
          "2026-10-28",
          "Just wrapped our earnings call.\n\nMicrosoft Cloud revenue surpassed $63B.",
        ),
        post(
          "cnbc",
          "Satya Nadella revived Microsoft. | CNBC",
          "2026-11-20",
          "Satya Nadella revived Microsoft.",
        ),
        post(
          "satya-nadella-4b1",
          "My first week at Microsoft. | Satya Nadella",
          "2026-11-22",
          "My first week at Microsoft as an intern.",
        ),
        {
          title: "Satya Nadella",
          url: "https://linkedin.com/in/satyanadella",
          text: "# Satya Nadella",
          publishedDate: "2026-11-21T00:00:00.000Z",
        },
        post(
          "satyanadella",
          "Highlights from my Ignite keynote. | Satya Nadella",
          "2026-11-18",
          "Highlights from my Ignite keynote.",
        ),
        post(
          "satyanadella",
          "In my annual letter. | Satya Nadella",
          "2026-10-21",
          "In my annual letter.",
        ),
        post(
          "satyanadella",
          "Systems of record. | Satya Nadella",
          "2026-10-08",
          "Systems of record.",
        ),
        post(
          "SatyaNadella",
          "Ignite is next week. | Satya Nadella",
          "2026-11-10",
          "Ignite is next week.",
        ),
      ],
    });
    const found = await exa.posts({ name: "Satya Nadella", company: "Microsoft", sinceIso: SINCE });
    expect(found.map(({ label, text }) => ({ label, text }))).toEqual([
      { label: "LinkedIn, Nov 18", text: "Highlights from my Ignite keynote." },
      { label: "LinkedIn, Nov 10", text: "Ignite is next week." },
      {
        label: "LinkedIn, Oct 28",
        text: "Just wrapped our earnings call. Microsoft Cloud revenue surpassed $63B.",
      },
      { label: "LinkedIn, Oct 21", text: "In my annual letter." },
    ]);
    expect(found[0]).toEqual({
      title: "Highlights from my Ignite keynote.",
      url: "https://www.linkedin.com/posts/satyanadella_activity-1-abcd",
      text: "Highlights from my Ignite keynote.",
      publishedAt: "2026-11-18",
      label: "LinkedIn, Nov 18",
    });
  });

  test("without a LinkedIn profile, keeps posts whose author name matches and that mention the company", async () => {
    const { exa } = exaRouted({
      people: [RYAN_PROFILE],
      posts: [
        post(
          "dhruvarora999",
          "New job. | Dhruv Arora",
          "2026-10-05",
          "Joined Freehand after Eightfold.",
        ),
        post(
          "dhruvarora26",
          "Shipping at TurboML. | Dhruv Arora",
          "2026-11-02",
          "Shipped evals at TurboML.",
        ),
        post(
          "dhruv-malhotra",
          "TurboML is hiring. | Dhruv Malhotra",
          "2026-11-03",
          "TurboML is hiring.",
        ),
      ],
    });
    const found = await exa.posts({ name: "Dhruv Arora", company: "TurboML", sinceIso: SINCE });
    expect(found.map((finding) => finding.url)).toEqual([
      "https://www.linkedin.com/posts/dhruvarora26_activity-1-abcd",
    ]);
  });

  test("when the people search fails, posts still answer by author name", async () => {
    const calls: Call[] = [];
    const fetchImpl: Fetch = async (url, init) => {
      calls.push({ url, init });
      if (kindOf(bodyOf({ url, init })) === "people") return new Response("down", { status: 502 });
      return results(post("satyanadella", "Ignite. | Satya Nadella", "2026-11-18", "Ignite."));
    };
    const exa = createExaResearch({ apiKey: API_KEY, fetchImpl, now: () => NOW });
    const found = await exa.posts({ name: "Satya Nadella", company: "", sinceIso: SINCE });
    expect(found.map((finding) => finding.text)).toEqual(["Ignite."]);
  });

  test("removes the title echo, engagement counts, and a reshared post from the text", async () => {
    const title = "Tomorrow: a podcast with Satya | Gergely Orosz";
    const { exa } = exaRouted({
      posts: [
        {
          title,
          url: "https://www.linkedin.com/posts/gergelyorosz_tomorrow-activity-2",
          publishedDate: "2026-11-15T00:00:00.000Z",
          text: [
            `# ${title} · LinkedIn · 2026-11-15T00:00:00+00:00`,
            "**Gergely Orosz**: Writing The Pragmatic Engineer.",
            "---",
            "Tomorrow: a podcast with Satya",
            "Update: it's out!",
            `${title} image`,
            "1,204 reactions",
            "**Reshared from Neo:**",
            "> Episode 1.",
          ].join("\n"),
        },
      ],
    });
    const [found] = await exa.posts({ name: "Gergely Orosz", company: "", sinceIso: SINCE });
    expect(found?.text).toBe("Tomorrow: a podcast with Satya. Update: it's out!");
  });

  test("labels a post from an earlier year with the year", async () => {
    const { exa } = exaRouted({
      people: [SATYA_PROFILE],
      posts: [
        post("satyanadella", "Happy new year. | Satya Nadella", "2025-12-30", "Happy new year."),
      ],
    });
    const [found] = await exa.posts({
      name: "Satya Nadella",
      company: "Microsoft",
      sinceIso: "2025-08-28T00:00:00.000Z",
    });
    expect(found?.label).toBe("LinkedIn, Dec 30, 2025");
  });

  test("an undated post is labelled LinkedIn and comes last", async () => {
    const { exa } = exaRouted({
      people: [SATYA_PROFILE],
      posts: [
        post("satyanadella", "Undated. | Satya Nadella", undefined, "Undated."),
        post("satyanadella", "Dated. | Satya Nadella", "2026-11-01", "Dated."),
      ],
    });
    const found = await exa.posts({ name: "Satya Nadella", company: "", sinceIso: SINCE });
    expect(found.map((finding) => finding.label)).toEqual(["LinkedIn, Nov 1", "LinkedIn"]);
  });
});

describe("createExaResearch web", () => {
  test("sends the goal query twice, for the last year and for any date, with LinkedIn and the Exa people library excluded", async () => {
    const { exa, calls } = exaWith(results(), results());
    await exa.web({ name: "Tim Cook", company: "Apple", goal: "get an internship" });
    const body = {
      query: '"Tim Cook" Apple internship',
      excludeDomains: ["linkedin.com", "exa.ai"],
      numResults: 8,
      contents: { text: { maxCharacters: 2000 } },
    };
    expect(calls.map(bodyOf)).toEqual([
      { ...body, startPublishedDate: "2025-11-26T09:00:00.000Z" },
      body,
    ]);
  });

  const dated = (slug: string, date: string) => ({
    title: `Tim Cook at Apple: ${slug}`,
    url: `https://news.example/${slug}`,
    publishedDate: `${date}T00:00:00.000Z`,
    text: "Tim Cook spoke about Apple.",
  });

  test("two recent pages that survive the filters are all the brief gets, with no older page", async () => {
    const { exa } = exaWith(
      results(dated("recent-1", "2026-10-01"), dated("recent-2", "2026-03-01")),
      results(dated("old-1", "2015-09-23"), dated("recent-1", "2026-10-01")),
    );
    const found = await exa.web({ name: "Tim Cook", company: "Apple", goal: "an internship" });
    expect(found.map((finding) => finding.url)).toEqual([
      "https://news.example/recent-1",
      "https://news.example/recent-2",
    ]);
  });

  test("fewer than two recent pages are topped up with older ones, recent first and without repeats", async () => {
    const offTopic = { ...dated("bake-off", "2026-09-01"), title: "Pie", text: "A pecan pie won." };
    const { exa } = exaWith(
      results(dated("recent-1", "2026-10-01"), offTopic),
      results(
        dated("recent-1", "2026-10-01"),
        dated("old-1", "2015-09-23"),
        dated("old-2", "2013-06-11"),
      ),
    );
    const found = await exa.web({ name: "Tim Cook", company: "Apple", goal: "an internship" });
    expect(found.map((finding) => finding.label)).toEqual([
      "news.example, Oct 2026",
      "news.example, Sep 2015",
      "news.example, Jun 2013",
    ]);
  });

  test("keeps pages that mention the person and the company, at most four, labelled by site and month", async () => {
    const page = (title: string, url: string, date: string | undefined, text: string) => ({
      title,
      url,
      ...(date === undefined ? {} : { publishedDate: date }),
      text,
    });
    const { exa } = exaWith(
      results(),
      results(
        page(
          "Apple's Tim Cook started out with a $1.10-an-hour job | Fortune",
          "https://fortune.com/2025/01/17/tim-cook-first-job/",
          "2025-01-17T11:25:39.000Z",
          "Apple's Tim Cook started out with a $1.10-an-hour job | Fortune\n\n# Apple's Tim Cook started out\n\nCook said he learned the value of work early.",
        ),
        page(
          "Tim Cook wins the county bake-off",
          "https://ohio-news.example/bake-off",
          "2026-09-01T00:00:00.000Z",
          "Tim Cook of Dayton took first prize for his pecan pie.",
        ),
        page(
          "Apple hiring report",
          "https://example.com/apple-hiring",
          "2026-10-01T00:00:00.000Z",
          "Apple hires interns every summer.",
        ),
        page(
          "How Steve Jobs persuaded Tim Cook to join Apple",
          "https://www.cnbc.com/2019/04/16/tim-cook.html",
          "2019-04-16T13:26:55.000Z",
          "Jobs persuaded a 37-year-old Tim Cook to join Apple.",
        ),
        page(
          "Tim Cook - Leadership - Apple",
          "https://www.apple.com/leadership/tim-cook/",
          undefined,
          "Tim Cook is executive chairman.",
        ),
        page(
          "Tim Cook",
          "https://en.wikipedia.org/wiki/Tim_Cook",
          "2026-11-17T04:28:52.000Z",
          "| Born | Timothy Donald Cook |\n| --- | --- |\n| Title | Executive chairman of Apple |",
        ),
        page(
          "Tim Cook offers fan an internship",
          "https://www.cultofmac.com/news/tim-cook",
          "2015-09-23T11:02:29.000Z",
          "An internship worth celebrating.",
        ),
      ),
    );
    expect(
      await exa.web({ name: "Tim Cook", company: "Apple", goal: "get an internship" }),
    ).toEqual([
      {
        title: "Apple's Tim Cook started out with a $1.10-an-hour job | Fortune",
        url: "https://fortune.com/2025/01/17/tim-cook-first-job/",
        text: "Apple's Tim Cook started out. Cook said he learned the value of work early.",
        publishedAt: "2025-01-17",
        label: "Fortune, Jan 2025",
      },
      {
        title: "How Steve Jobs persuaded Tim Cook to join Apple",
        url: "https://www.cnbc.com/2019/04/16/tim-cook.html",
        text: "Jobs persuaded a 37-year-old Tim Cook to join Apple.",
        publishedAt: "2019-04-16",
        label: "cnbc.com, Apr 2019",
      },
      {
        title: "Tim Cook - Leadership - Apple",
        url: "https://www.apple.com/leadership/tim-cook/",
        text: "Tim Cook is executive chairman.",
        label: "Apple",
      },
      {
        title: "Tim Cook",
        url: "https://en.wikipedia.org/wiki/Tim_Cook",
        text: "Born: Timothy Donald Cook. Title: Executive chairman of Apple.",
        publishedAt: "2026-11-17",
        label: "en.wikipedia.org, Nov 2026",
      },
    ]);
  });
});

describe("createExaResearch errors", () => {
  test("a rejected request throws Exa: with the status and tag, never the key", async () => {
    const { exa } = exaWith(
      new Response(
        JSON.stringify({ requestId: "r", error: `Invalid key ${API_KEY}`, tag: "INVALID_API_KEY" }),
        {
          status: 401,
        },
      ),
    );
    const error = await exa
      .person({ name: "Tim Cook", company: "Apple" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Exa: 401 INVALID_API_KEY");
  });

  test("a server error without a JSON body throws Exa: with the status", async () => {
    const { exa } = exaWith(
      new Response("upstream down", { status: 503 }),
      new Response("upstream down", { status: 503 }),
    );
    await expect(exa.web({ name: "Tim Cook", company: "Apple", goal: "" })).rejects.toThrow(
      /^Exa: 503$/,
    );
  });

  test("a 200 without a results list throws", async () => {
    const { exa } = exaWith(
      new Response(JSON.stringify({ nope: true }), { status: 200 }),
      new Response(JSON.stringify({ nope: true }), { status: 200 }),
    );
    await expect(exa.web({ name: "Tim Cook", company: "Apple", goal: "" })).rejects.toThrow(
      "Exa: 200 with an unexpected body",
    );
  });
});
