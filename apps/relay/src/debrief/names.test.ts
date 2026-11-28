import { afterEach, describe, expect, test, vi } from "vitest";
import type { MentionedPerson } from "../live/memory-ledger";
import {
  createFakeResearch,
  createResearchScript,
  type PersonFinding,
  type PersonQuery,
} from "../ports/research";
import { DEBRIEF_TEXT_LIMITS } from "./draft";
import {
  consonantSkeleton,
  draftReferralFollowUp,
  levenshtein,
  nameSimilarity,
  soundex,
  type VerifiedPerson,
  verifyMentionedPeople,
} from "./names";

const hit = (name: string, headline: string, company: string): PersonFinding => ({
  headline,
  finding: {
    title: `${name} - ${headline} - ${company} | LinkedIn`,
    url: `https://www.linkedin.com/in/${name.toLowerCase().replace(/ /g, "-")}`,
    text: `${name} works at ${company}.`,
    label: "LinkedIn profile",
  },
});

const SAM: MentionedPerson = {
  name: "Sam McAndish",
  context: "from the AI department",
  turnIndex: 3,
};
const SAM_HIT = hit("Sam McCandlish", "Research Lead, AI", "Apple");

describe("similarity", () => {
  test("levenshtein counts edits", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("", "abc")).toBe(3);
    expect(levenshtein("same", "same")).toBe(0);
  });

  test("soundex codes names as American Soundex does", () => {
    expect(["Robert", "Rupert", "Ashcraft", "Tymczak", "Pfister", "Lee"].map(soundex)).toEqual([
      "R163",
      "R163",
      "A261",
      "T522",
      "P236",
      "L000",
    ]);
    expect(soundex("McAndish")).toBe(soundex("McCandlish"));
  });

  test("the consonant skeleton drops vowels and repeats", () => {
    expect(consonantSkeleton("McAndish")).toBe("mcndsh");
    expect(consonantSkeleton("McCandlish")).toBe("mcndlsh");
  });

  test("matches names speech recognition mangled", () => {
    expect(nameSimilarity("Sam McAndish", "Sam McCandlish")).toBe(0.93);
    expect(nameSimilarity("Sara Chen", "Sarah Chen")).toBe(0.95);
    expect(nameSimilarity("Sam McCandlish", "Samuel McCandlish")).toBe(0.95);
    expect(nameSimilarity("jon smyth", "John Smith")).not.toBeNull();
  });

  test("rejects a different person, even with the same first or last name", () => {
    expect(nameSimilarity("Sam McAndish", "Sam Altman")).toBeNull();
    expect(nameSimilarity("Sam McAndish", "Tim Cook")).toBeNull();
    expect(nameSimilarity("Sam McAndish", "Rachel McAndish")).toBeNull();
    expect(nameSimilarity("Sam", "Sam McCandlish")).toBeNull();
  });
});

describe("verifyMentionedPeople", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("corrects a misheard name to the matching person at the company", async () => {
    const search = vi.fn(async (_query: PersonQuery) => SAM_HIT);
    const [verified] = await verifyMentionedPeople({
      people: [SAM],
      company: "Apple Inc.",
      research: search,
    });
    expect(search).toHaveBeenCalledWith({ name: "Sam McAndish", company: "Apple Inc." });
    expect(verified).toEqual<VerifiedPerson>({
      heard: "Sam McAndish",
      name: "Sam McCandlish",
      context: "from the AI department",
      status: "corrected",
      role: "Research Lead, AI",
      url: "https://www.linkedin.com/in/sam-mccandlish",
      similarity: 0.93,
    });
  });

  test("verifies a name heard right, taking the page's spelling", async () => {
    const people = [{ name: "sarah chen", context: "on Infra", turnIndex: 1 }];
    const [verified] = await verifyMentionedPeople({
      people,
      company: "Apple",
      research: async () => hit("Sarah Chen", "Infrastructure Manager", "Apple"),
    });
    expect(verified).toMatchObject({ name: "Sarah Chen", status: "verified", similarity: 1 });
  });

  test("never swaps in an unrelated person, or a close name at another company", async () => {
    const unrelated = await verifyMentionedPeople({
      people: [SAM],
      company: "Apple",
      research: async () => hit("Tim Cook", "CEO", "Apple"),
    });
    const elsewhere = await verifyMentionedPeople({
      people: [SAM],
      company: "Apple",
      research: async () => hit("Sam McCandlish", "Research Lead", "Anthropic"),
    });
    for (const [verified] of [unrelated, elsewhere]) {
      expect(verified).toEqual<VerifiedPerson>({
        heard: "Sam McAndish",
        name: "Sam McAndish",
        context: "from the AI department",
        status: "unverified",
        role: null,
        url: null,
        similarity: 0,
      });
    }
  });

  test("works with a research port", async () => {
    const research = createFakeResearch(createResearchScript());
    const [verified] = await verifyMentionedPeople({
      people: [{ name: "Alex Chen", context: "", turnIndex: 0 }],
      company: "Sequoia",
      research,
    });
    expect(verified).toMatchObject({
      name: "Alex Chen",
      status: "verified",
      role: "Partner at Sequoia, leads seed rounds in AI wearables",
      url: "https://www.linkedin.com/in/alex-chen-sequoia",
    });
  });

  test("a lookup that hangs past the deadline comes back unverified while others finish", async () => {
    vi.useFakeTimers();
    const people = [SAM, { name: "Sarah Chen", context: "", turnIndex: 1 }];
    const result = verifyMentionedPeople({
      people,
      company: "Apple",
      timeoutMs: 1_000,
      research: ({ name }) =>
        name === "Sarah Chen"
          ? Promise.resolve(hit("Sarah Chen", "Infrastructure Manager", "Apple"))
          : new Promise<PersonFinding | null>(() => undefined),
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const [sam, sarah] = await result;
    expect(sam?.status).toBe("unverified");
    expect(sarah?.status).toBe("verified");
  });

  test("never throws on a failed or throwing lookup", async () => {
    const rejected = await verifyMentionedPeople({
      people: [SAM],
      company: "Apple",
      research: () => Promise.reject(new Error("search down")),
    });
    const thrown = await verifyMentionedPeople({
      people: [SAM],
      company: "Apple",
      research: () => {
        throw new Error("bad key");
      },
    });
    expect([rejected[0]?.status, thrown[0]?.status]).toEqual(["unverified", "unverified"]);
  });

  test("looks up at most three people at once and returns everyone", async () => {
    const search = vi.fn(async () => null);
    const people = ["Ava Brown", "Ben Clark", "Cleo Davis", "Dan Evans", "Eve Foster"].map(
      (name, turnIndex) => ({
        name,
        context: "",
        turnIndex,
      }),
    );
    const verified = await verifyMentionedPeople({ people, company: "Apple", research: search });
    expect(search).toHaveBeenCalledTimes(3);
    expect(verified.map(({ name, status }) => `${name} ${status}`)).toEqual(
      people.map(({ name }) => `${name} unverified`),
    );
  });

  test("skips the lookup without research, a company, or a full name", async () => {
    const search = vi.fn(async () => SAM_HIT);
    const lone = { name: "Sam", context: "", turnIndex: 0 };
    expect((await verifyMentionedPeople({ people: [SAM], company: "Apple" }))[0]?.status).toBe(
      "unverified",
    );
    expect(
      (await verifyMentionedPeople({ people: [SAM], company: " ", research: search }))[0]?.status,
    ).toBe("unverified");
    expect(
      (await verifyMentionedPeople({ people: [lone], company: "Apple", research: search }))[0]
        ?.status,
    ).toBe("unverified");
    expect(search).not.toHaveBeenCalled();
  });
});

describe("draftReferralFollowUp", () => {
  const corrected: VerifiedPerson = {
    heard: "Sam McAndish",
    name: "Sam McCandlish",
    context: "from the AI department",
    status: "corrected",
    role: "Research Lead, AI",
    url: "https://www.linkedin.com/in/sam-mccandlish",
    similarity: 0.93,
  };

  test("names the person, their role, the goal, and who sent the wearer", () => {
    expect(draftReferralFollowUp(corrected, "Tim Cook", "an internship")).toBe(
      "Reach out to Sam McCandlish (Research Lead, AI) about an internship; mention Tim Cook sent you.",
    );
  });

  test("flags an unconfirmed spelling and falls back to what was said about them", () => {
    const unverified: VerifiedPerson = {
      ...corrected,
      name: "Sam McAndish",
      status: "unverified",
      role: null,
      url: null,
    };
    expect(draftReferralFollowUp(unverified, "Tim Cook", "an internship")).toBe(
      "Reach out to Sam McAndish (from the AI department, spelling unconfirmed) about an internship; mention Tim Cook sent you.",
    );
  });

  test("stays short with nothing but a name, and within the next-step limit", () => {
    const bare: VerifiedPerson = { ...corrected, role: null, context: "", status: "verified" };
    expect(draftReferralFollowUp(bare, "", "")).toBe("Reach out to Sam McCandlish.");
    const long = draftReferralFollowUp(corrected, "Tim Cook", "x ".repeat(200));
    expect(long.length).toBeLessThanOrEqual(DEBRIEF_TEXT_LIMITS.nextStep);
  });
});
