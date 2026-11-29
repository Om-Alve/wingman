import { BRIEF_SLOTS } from "@backchannel/shared";
import { z } from "zod";
import { requiredSlotLine } from "../briefs/draft";
import { sentences, tidy } from "../text";
import type { Fetch } from "./fetch";
import type { Finding, PersonFinding, PersonQuery, ResearchPort } from "./research";

export const EXA_SEARCH_URL = "https://api.exa.ai/search";

export type ExaResearchOptions = { apiKey: string; fetchImpl: Fetch; now: () => Date };

export type ExaSearchBody = {
  query: string;
  category?: "people";
  includeDomains?: string[];
  excludeDomains?: string[];
  startPublishedDate?: string;
  numResults: number;
  contents?: { text: { maxCharacters: number } };
};

export const EXA_LIMITS = {
  title: 200,
  author: 100,
  text: 8_000,
  findingText: 1_500,
  posts: 4,
  pages: 4,
} as const;

const PEOPLE_RESULTS = 5;
const POST_RESULTS = 10;
const WEB_RESULTS = 8;
// A LinkedIn profile lists experience after the about section, so the company often appears late.
const PROFILE_TEXT_CHARS = 4_000;
const PAGE_TEXT_CHARS = 2_000;

// Exa's own people library repeats the LinkedIn profile that person() already found.
const WEB_EXCLUDED_DOMAINS = ["linkedin.com", "exa.ai"] as const;

const NO_GOAL_TOPIC = "interview profile background";

// Famous people have years of coverage, so the web search asks for the last year first.
const WEB_RECENT_DAYS = 365;
const MIN_RECENT_PAGES = 2;
const DAY_MS = 24 * 60 * 60_000;

const LINKEDIN_PROFILE_URL = /^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/?#]+)/i;
const LINKEDIN_POST_URL = /^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/posts\/([^/?#_]+)_/i;
const PROFILE_MEMO_MS = 5 * 60_000;

function slugOf(pattern: RegExp, url: string): string | null {
  return pattern.exec(url)?.[1]?.toLowerCase() ?? null;
}

const profileSlugOf = (url: string) => slugOf(LINKEDIN_PROFILE_URL, url);
const postSlug = (url: string) => slugOf(LINKEDIN_POST_URL, url);

const ExaResultSchema = z.object({
  title: z
    .string()
    .transform((title) => tidy(title, EXA_LIMITS.title))
    .pipe(z.string().min(1)),
  url: z.url({ protocol: /^https?$/ }),
  publishedDate: z.iso.datetime({ offset: true }).optional().catch(undefined),
  author: z
    .string()
    .nullish()
    .catch(undefined)
    .transform((author) => tidy(author ?? "", EXA_LIMITS.author)),
  text: z
    .string()
    .optional()
    .catch(undefined)
    .transform((text) => (text ?? "").slice(0, EXA_LIMITS.text)),
});

type ExaResult = z.infer<typeof ExaResultSchema>;

const ExaResponseSchema = z.object({ results: z.array(z.unknown()) });

const ExaErrorSchema = z.object({ tag: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) });

const STOP_WORDS = new Set([
  "a",
  "about",
  "an",
  "and",
  "at",
  "be",
  "for",
  "from",
  "get",
  "help",
  "i",
  "im",
  "in",
  "into",
  "is",
  "like",
  "me",
  "my",
  "need",
  "of",
  "on",
  "or",
  "prepare",
  "some",
  "the",
  "their",
  "them",
  "to",
  "trying",
  "want",
  "with",
  "would",
]);

function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/['\u2019]s\b/g, "")
    .replace(/['\u2019.]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

// A requested name matches when all its words appear in the candidate and the candidate has at
// most one extra word, such as a middle name. "Om Alve" therefore rejects "Om Malve".
export function nameMatches(requested: string, candidate: string): boolean {
  const wanted = new Set(words(requested));
  const found = new Set(words(candidate));
  if (wanted.size === 0) return false;
  for (const word of wanted) if (!found.has(word)) return false;
  return found.size <= wanted.size + 1;
}

function mentions(text: string, phrase: string): boolean {
  const wanted = words(phrase);
  if (wanted.length === 0) return true;
  return ` ${words(text).join(" ")} `.includes(` ${wanted.join(" ")} `);
}

export function webQuery({ name, company, goal }: PersonQuery & { goal: string }): string {
  const known = new Set([...words(name), ...words(company)]);
  const content = [...new Set(words(goal))].filter(
    (word) => !STOP_WORDS.has(word) && !known.has(word),
  );
  const topic = content.length === 0 ? NO_GOAL_TOPIC : content.join(" ");
  return [`"${name.trim()}"`, company.trim(), topic].filter((part) => part !== "").join(" ");
}

function shortDate(iso: string, withYear: boolean): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(new Date(iso));
}

function monthYear(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso));
}

function sameYear(iso: string, now: Date): boolean {
  return new Date(iso).getUTCFullYear() === now.getUTCFullYear();
}

function postLabel(publishedDate: string | undefined, now: Date): string {
  if (publishedDate === undefined) return "LinkedIn";
  return `LinkedIn, ${shortDate(publishedDate, !sameYear(publishedDate, now))}`;
}

const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

function siteName(url: string, title: string): string {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const suffix = /\s[|\-\u2013\u2014]\s([^|\-\u2013\u2014]{2,40})$/.exec(title)?.[1]?.trim() ?? "";
  const brand = compact(suffix);
  return brand.length >= 2 && compact(host).includes(brand) ? suffix : host;
}

function webLabel({ url, title, publishedDate }: ExaResult): string {
  const site = siteName(url, title);
  return publishedDate === undefined ? site : `${site}, ${monthYear(publishedDate)}`;
}

function plainLine(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/\*\*|__/g, "")
    .trim();
}

function tableRow(line: string): string {
  if (!line.startsWith("|")) return line;
  return line
    .replace(/^\|\s*|\s*\|$/g, "")
    .replace(/\s*\|\s*/g, ": ")
    .trim();
}

const TABLE_RULE = /^[-:\s]*$/;

function asText(lines: readonly string[]): string {
  const sentences = lines
    .map((line) => tableRow(plainLine(line)))
    .filter((line) => !TABLE_RULE.test(line))
    .map((line) => (/[.!?:;]$/.test(line) ? line : `${line}.`));
  return tidy(sentences.join(" "), EXA_LIMITS.findingText);
}

function personName(title: string): string {
  return title.split(/\s+[|\-\u2013\u2014]\s+/)[0] ?? title;
}

const PROFILE_NOISE = /^(?:\d[\d,]*\+?\s+connections\b|department:|total experience:)/i;

function profileLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^#\s/.test(line) && !PROFILE_NOISE.test(line));
}

// A LinkedIn profile puts its headline on the line after the name. Other profile pages open with
// a biography, whose first sentence reads better without its parentheses.
function headlineOf(text: string, title: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const named = lines[0]?.startsWith("# ") === true ? lines.slice(1) : lines;
  const [first = ""] = named;
  if (first !== "" && !first.startsWith("#")) return plainLine(first);
  const [bio = title] = named.filter((line) => !line.startsWith("#")).map(plainLine);
  return (sentences(bio)[0] ?? bio).replace(/\s*\([^)]*\)/g, "");
}

function profileFinding(result: ExaResult): PersonFinding {
  const lines = profileLines(result.text);
  const headline = headlineOf(result.text, result.title);
  const linkedIn = LINKEDIN_PROFILE_URL.test(result.url);
  return {
    headline: requiredSlotLine(headline, BRIEF_SLOTS.headline),
    finding: {
      title: result.title,
      url: result.url,
      text: asText(lines),
      label: linkedIn ? "LinkedIn" : siteName(result.url, result.title),
    },
  };
}

function postAuthor({ title, author }: ExaResult): string {
  const bar = title.lastIndexOf(" | ");
  return bar < 0 ? author : title.slice(bar + 3);
}

function postTitle({ title }: ExaResult): string {
  const bar = title.lastIndexOf(" | ");
  return bar < 0 ? title : title.slice(0, bar);
}

const ENGAGEMENT_LINE =
  /^(?:\d[\d,.]*\s*(?:comments?|reactions?|reposts?|likes?)\b|(?:comments?|reactions?|reposts?|likes?):\s*\d)/i;
const LINKEDIN_DATE_LINE = /\u00b7\s*LinkedIn\s*\u00b7/;

function isTitleEcho(line: string, title: string): boolean {
  const said = words(line).join(" ");
  const echo = words(title).join(" ");
  return said === echo || said === `${echo} image`;
}

// Exa renders a post as "# <title> · LinkedIn · <date>", the author line, a rule, the body, and
// then "## Comments" or "## Engagement". Only the body is the person's own words.
function postBody(text: string, title: string): string {
  let lines = text.split("\n").map((line) => line.trim());
  const rule = lines.indexOf("---");
  if (rule >= 0 && rule < 8) {
    lines = lines.slice(rule + 1);
  } else {
    lines = lines.filter((line) => !LINKEDIN_DATE_LINE.test(line) && !/^\*\*[^*]+\*\*/.test(line));
  }
  const end = lines.findIndex((line) => /^#{1,6}\s/.test(line) || /^\*\*Reshared from/i.test(line));
  const body = end < 0 ? lines : lines.slice(0, end);
  return asText(
    body.filter((line) => line !== "" && !ENGAGEMENT_LINE.test(line) && !isTitleEcho(line, title)),
  );
}

function pageText({ text, title }: ExaResult): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !isTitleEcho(plainLine(line), title));
  return asText(lines);
}

function isoDay(publishedDate: string | undefined): { publishedAt?: string } {
  return publishedDate === undefined ? {} : { publishedAt: publishedDate.slice(0, 10) };
}

const byNewest = (a: ExaResult, b: ExaResult) =>
  (b.publishedDate ?? "").localeCompare(a.publishedDate ?? "");

export function recentFirst<T extends { url: string }>(
  recent: readonly T[],
  anyDate: readonly T[],
): T[] {
  if (recent.length >= MIN_RECENT_PAGES) return [...recent];
  const seen = new Set(recent.map((result) => result.url));
  return [...recent, ...anyDate.filter((result) => !seen.has(result.url))];
}

type ExaClient = { apiKey: string; fetchImpl: Fetch };

async function exaSearch(
  { apiKey, fetchImpl }: ExaClient,
  body: ExaSearchBody,
): Promise<ExaResult[]> {
  const response = await fetchImpl(EXA_SEARCH_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = ExaErrorSchema.safeParse(await response.json().catch(() => null));
    throw new Error(`Exa: ${response.status}${error.success ? ` ${error.data.tag}` : ""}`);
  }
  const parsed = ExaResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error("Exa: 200 with an unexpected body");
  return parsed.data.results.flatMap((result) => {
    const valid = ExaResultSchema.safeParse(result);
    return valid.success ? [valid.data] : [];
  });
}

const X_PROFILE_URL =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/i;
const X_RESERVED_PATHS = new Set(["home", "explore", "search", "i", "intent", "share", "hashtag"]);
const HANDLE_RESULTS = 5;

// X renders a profile title as "Display Name (@handle) / X".
function xDisplayName(title: string): string {
  const at = title.indexOf(" (@");
  return at < 0 ? title.replace(/\s+\/\s+(?:X|Twitter)$/, "") : title.slice(0, at);
}

export function createExaHandleFinder(client: ExaClient) {
  return async (name: string, company: string): Promise<string | null> => {
    const results = await exaSearch(client, {
      query: `${name.trim()} ${company.trim()}`.trim(),
      includeDomains: ["x.com", "twitter.com"],
      numResults: HANDLE_RESULTS,
    });
    for (const result of results) {
      const handle = X_PROFILE_URL.exec(result.url)?.[1];
      if (handle === undefined || X_RESERVED_PATHS.has(handle.toLowerCase())) continue;
      if (nameMatches(name, xDisplayName(result.title))) return handle;
    }
    return null;
  };
}

export function createExaResearch({ apiKey, fetchImpl, now }: ExaResearchOptions): ResearchPort {
  const search = (body: ExaSearchBody) => exaSearch({ apiKey, fetchImpl }, body);

  const subject = ({ name, company }: PersonQuery) => `${name.trim()} ${company.trim()}`.trim();

  // person() and posts() run in parallel for the same brief. They share one people search, so
  // posts can keep only those whose url carries the found profile's slug.
  const profiles = new Map<string, { at: number; best: Promise<ExaResult | null> }>();

  async function findProfile(query: PersonQuery): Promise<ExaResult | null> {
    const results = await search({
      query: subject(query),
      category: "people",
      numResults: PEOPLE_RESULTS,
      contents: { text: { maxCharacters: PROFILE_TEXT_CHARS } },
    });
    const accepted = results.filter(
      (result) =>
        nameMatches(query.name, personName(result.title)) && mentions(result.text, query.company),
    );
    return accepted.find((result) => LINKEDIN_PROFILE_URL.test(result.url)) ?? accepted[0] ?? null;
  }

  function profileOf(query: PersonQuery): Promise<ExaResult | null> {
    const at = now().getTime();
    for (const [key, entry] of profiles) {
      if (at - entry.at >= PROFILE_MEMO_MS) profiles.delete(key);
    }
    const key = words(subject(query)).join(" ");
    const known = profiles.get(key);
    if (known !== undefined) return known.best;
    const best = findProfile(query);
    profiles.set(key, { at, best });
    best.catch(() => profiles.delete(key));
    return best;
  }

  function isOwnPost(result: ExaResult, query: PersonQuery, profile: ExaResult | null): boolean {
    const slug = postSlug(result.url);
    if (slug === null) return false;
    const profileSlug = profile === null ? null : profileSlugOf(profile.url);
    if (profileSlug !== null) return slug === profileSlug;
    return nameMatches(query.name, postAuthor(result)) && mentions(result.text, query.company);
  }

  return {
    async person(query) {
      const best = await profileOf(query);
      return best === null ? null : profileFinding(best);
    },

    async posts(query) {
      const [profile, results] = await Promise.all([
        profileOf(query).catch(() => null),
        search({
          query: subject(query),
          includeDomains: ["linkedin.com/posts"],
          startPublishedDate: query.sinceIso,
          numResults: POST_RESULTS,
          contents: { text: { maxCharacters: PAGE_TEXT_CHARS } },
        }),
      ]);
      return results
        .filter((result) => isOwnPost(result, query, profile))
        .sort(byNewest)
        .slice(0, EXA_LIMITS.posts)
        .map(
          (result): Finding => ({
            title: postTitle(result),
            url: result.url,
            text: postBody(result.text, result.title),
            ...isoDay(result.publishedDate),
            label: postLabel(result.publishedDate, now()),
          }),
        )
        .filter((finding) => finding.text !== "");
    },

    async web(query) {
      const body: ExaSearchBody = {
        query: webQuery(query),
        excludeDomains: [...WEB_EXCLUDED_DOMAINS],
        numResults: WEB_RESULTS,
        contents: { text: { maxCharacters: PAGE_TEXT_CHARS } },
      };
      const sinceIso = new Date(now().getTime() - WEB_RECENT_DAYS * DAY_MS).toISOString();
      const [recent, anyDate] = await Promise.all([
        search({ ...body, startPublishedDate: sinceIso }),
        search(body),
      ]);
      const about = (result: ExaResult) => {
        const page = `${result.title}\n${result.text}`;
        return mentions(page, query.name) && mentions(page, query.company);
      };
      return recentFirst(recent.filter(about), anyDate.filter(about))
        .slice(0, EXA_LIMITS.pages)
        .map(
          (result): Finding => ({
            title: result.title,
            url: result.url,
            text: pageText(result),
            ...isoDay(result.publishedDate),
            label: webLabel(result),
          }),
        );
    },
  };
}
