import { describe, expect, test } from "vitest";
import type { Fetch } from "./fetch";
import { createExaHandleFinder, EXA_SEARCH_URL } from "./research-exa";
import { createXSocial, type FindHandle } from "./social-x";

const TOKEN = "dummy-x-token";

type Call = { url: string; init: RequestInit };

function scripted(...responses: Response[]) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({ url, init });
    const response = responses.shift();
    if (response === undefined) throw new Error(`no scripted response for ${url}`);
    return response;
  };
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const TIM_USER = { data: { id: "1636590253", name: "Tim Cook", username: "tim_cook" } };

const TIM_POSTS = {
  data: [
    {
      id: "1991000000000000001",
      text: "Our interns this summer asked the hardest questions in the room.",
      created_at: "2026-11-21T16:02:11.000Z",
      edit_history_tweet_ids: ["1991000000000000001"],
    },
    { id: "1988000000000000002", text: "Accessibility is a core value at Apple." },
  ],
  meta: { result_count: 2 },
};

function xWith(handle: string | null, ...responses: Response[]) {
  const fetch = scripted(...responses);
  const asked: Array<[string, string]> = [];
  const findHandle: FindHandle = async (name, company) => {
    asked.push([name, company]);
    return handle;
  };
  return {
    ...fetch,
    asked,
    social: createXSocial({ bearerToken: TOKEN, fetchImpl: fetch.fetchImpl, findHandle }),
  };
}

describe("createXSocial", () => {
  test("looks up the handle, then the user's recent original posts, with the bearer token", async () => {
    const { social, calls, asked } = xWith("tim_cook", json(TIM_USER), json(TIM_POSTS));
    await social.recentPosts({ name: "Tim Cook", company: "Apple" });
    expect(asked).toEqual([["Tim Cook", "Apple"]]);
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.x.com/2/users/by/username/tim_cook",
      "https://api.x.com/2/users/1636590253/tweets?max_results=5&exclude=retweets%2Creplies&post.fields=created_at",
    ]);
    for (const call of calls) {
      expect(call.init).toEqual({ method: "GET", headers: { Authorization: `Bearer ${TOKEN}` } });
    }
  });

  test("maps each post to a dated finding that links to it", async () => {
    const { social } = xWith("tim_cook", json(TIM_USER), json(TIM_POSTS));
    expect(await social.recentPosts({ name: "Tim Cook", company: "Apple" })).toEqual([
      {
        title: "Tim Cook on X",
        url: "https://x.com/tim_cook/status/1991000000000000001",
        text: "Our interns this summer asked the hardest questions in the room.",
        publishedAt: "2026-11-21",
        label: "X, Nov 21",
      },
      {
        title: "Tim Cook on X",
        url: "https://x.com/tim_cook/status/1988000000000000002",
        text: "Accessibility is a core value at Apple.",
        label: "X",
      },
    ]);
  });

  test("with no handle found, it returns nothing and makes no request", async () => {
    const { social, calls } = xWith(null);
    expect(await social.recentPosts({ name: "Om Alve", company: "TurboML" })).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("a handle that is not a valid X username is treated as no handle", async () => {
    const { social, calls } = xWith("not a handle!");
    expect(await social.recentPosts({ name: "Om Alve", company: "" })).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("a username X does not know gives no posts", async () => {
    const { social, calls } = xWith(
      "gone_user",
      json({
        errors: [
          {
            title: "Not Found Error",
            detail: "Could not find user",
            type: "https://api.x.com/2/problems/resource-not-found",
          },
        ],
      }),
    );
    expect(await social.recentPosts({ name: "Gone User", company: "" })).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  test("a user with no recent posts gives an empty list", async () => {
    const { social } = xWith("tim_cook", json(TIM_USER), json({ meta: { result_count: 0 } }));
    expect(await social.recentPosts({ name: "Tim Cook", company: "Apple" })).toEqual([]);
  });

  test.each([401, 403, 429, 503])(
    "a %i throws X: and the status, never the token",
    async (status) => {
      const { social } = xWith(
        "tim_cook",
        json({ title: "Unauthorized", detail: `Bearer ${TOKEN} rejected`, status }, status),
      );
      const error = await social
        .recentPosts({ name: "Tim Cook", company: "Apple" })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(`X: ${status}`);
    },
  );

  test("a failure fetching posts after the user lookup also throws X: and the status", async () => {
    const { social } = xWith("tim_cook", json(TIM_USER), json({ title: "Too Many Requests" }, 429));
    await expect(social.recentPosts({ name: "Tim Cook", company: "Apple" })).rejects.toThrow(
      /^X: 429$/,
    );
  });
});

describe("createExaHandleFinder", () => {
  const profile = (handle: string, title: string) => ({ title, url: `https://x.com/${handle}` });

  function finderWith(...results: unknown[]) {
    const fetch = scripted(json({ requestId: "r", results }));
    return {
      ...fetch,
      findHandle: createExaHandleFinder({ apiKey: "exa-test-key", fetchImpl: fetch.fetchImpl }),
    };
  }

  test("searches only x.com and twitter.com for the name and company", async () => {
    const { findHandle, calls } = finderWith();
    await findHandle("Satya Nadella", "Microsoft");
    expect(calls[0]?.url).toBe(EXA_SEARCH_URL);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      query: "Satya Nadella Microsoft",
      includeDomains: ["x.com", "twitter.com"],
      numResults: 5,
    });
  });

  test("accepts a profile url whose display name matches", async () => {
    const { findHandle } = finderWith(
      profile("snadel", "Satya Nadel (@snadel) / X"),
      { title: "Satya Nadella on X: Ignite", url: "https://x.com/satyanadella/status/1991" },
      profile("search", "Satya Nadella (@search) / X"),
      profile("satyanadella", "Satya Nadella (@satyanadella) / X"),
    );
    expect(await findHandle("Satya Nadella", "Microsoft")).toBe("satyanadella");
  });

  test("rejects similar names, posts, and non-X pages, and then finds no handle", async () => {
    const { findHandle } = finderWith(
      profile("ommalve", "Om Malve (@ommalve) / X"),
      { title: "Om Alve (@alve_om) / X", url: "https://x.com/alve_om/status/1" },
      { title: "Om Alve (@alve_om)", url: "https://nitter.example/alve_om" },
    );
    expect(await findHandle("Om Alve", "TurboML")).toBe(null);
  });
});
