// Plain node loads this one shared file, which imports nothing.
import { lensAscii } from "../../../packages/shared/src/lens.ts";

const NOTION_API_URL = "https://api.notion.com/v1";
const NOTION_VERSION = "2026-03-11";
const PAGE_SIZE = 100;

/** @typedef {{ id: string; url: string; title: string; properties: Record<string, NotionProperty> }} NotionPage */
/** @typedef {{ type: string; title?: Array<{ plain_text: string }>; rich_text?: Array<{ plain_text: string }>; select?: { name: string } | null }} NotionProperty */
/** @typedef {{ id: string; type: string; text: string; mentions: string[] }} NotionLine */
/** @typedef {{ plain_text: string; type?: string; mention?: { type?: string; page?: { id: string } } }} NotionText */
/** @typedef {{ speaker: number; text: string; afterFrames: number; turnEnd: boolean }} ScriptedSegment */
/** @typedef {(url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>} NotionFetch */

/** @param {Array<{ plain_text: string }> | undefined} parts */
const plain = (parts) => (parts ?? []).map((part) => part.plain_text).join("");

/**
 * The ids of the pages a rich text mentions.
 * @param {NotionText[] | undefined} parts
 */
const mentionedPages = (parts) =>
  (parts ?? []).flatMap((part) => (part.mention?.page === undefined ? [] : [part.mention.page.id]));

/**
 * The plain text of a title, rich text, or select property.
 * @param {NotionProperty | undefined} property
 */
export function propertyText(property) {
  if (property === undefined) return "";
  if (property.type === "title") return plain(property.title);
  if (property.type === "rich_text") return plain(property.rich_text);
  if (property.type === "select") return property.select?.name ?? "";
  return "";
}

/**
 * A read-only Notion client for the walk. It reads only the two data sources, the pages their
 * queries returned, and the Playbook page, and it never calls search.
 * @param {{ token: string; conversationsDataSourceId: string; peopleDataSourceId: string; playbookPageId: string; fetchImpl?: NotionFetch }} options
 */
export function createNotionReader({
  token,
  conversationsDataSourceId,
  peopleDataSourceId,
  playbookPageId,
  fetchImpl = fetch,
}) {
  const dataSources = { conversations: conversationsDataSourceId, people: peopleDataSourceId };
  /** @type {Set<string>} */
  const readable = new Set([playbookPageId]);

  /**
   * @param {"GET" | "POST"} method
   * @param {string} path
   * @param {unknown} [body]
   * @returns {Promise<any>}
   */
  async function send(method, path, body) {
    const response = await fetchImpl(`${NOTION_API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = /** @type {{ code?: string }} */ (await response.json());
    if (!response.ok) throw new Error(`Notion: ${response.status} ${json.code ?? ""}`.trim());
    return json;
  }

  return {
    /**
     * Pages in one data source whose title starts with `prefix`.
     * @param {"conversations" | "people"} which
     * @param {string} prefix
     * @returns {Promise<NotionPage[]>}
     */
    async prefixedPages(which, prefix) {
      const found = await send("POST", `/data_sources/${dataSources[which]}/query`, {
        filter: { property: "Name", title: { starts_with: prefix } },
        page_size: PAGE_SIZE,
      });
      /** @type {NotionPage[]} */
      const pages = found.results
        .map(
          (
            /** @type {{ id: string; url: string; properties: Record<string, NotionProperty> }} */ page,
          ) => ({
            id: page.id,
            url: page.url,
            title: propertyText(page.properties.Name),
            properties: page.properties,
          }),
        )
        .filter((/** @type {NotionPage} */ page) => page.title.startsWith(prefix));
      for (const page of pages) readable.add(page.id);
      return pages;
    },

    /**
     * The top-level blocks of the Playbook page or of a page a query returned.
     * @param {string} pageId
     * @returns {Promise<NotionLine[]>}
     */
    async lines(pageId) {
      if (!readable.has(pageId)) throw new Error(`the walk does not read page ${pageId}`);
      /** @type {NotionLine[]} */
      const lines = [];
      let cursor = null;
      do {
        const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
        if (cursor !== null) query.set("start_cursor", cursor);
        const list = await send("GET", `/blocks/${pageId}/children?${query}`);
        for (const block of list.results) {
          const parts = block[block.type]?.rich_text;
          lines.push({
            id: block.id,
            type: block.type,
            text: plain(parts),
            mentions: mentionedPages(parts),
          });
        }
        cursor = list.has_more ? list.next_cursor : null;
      } while (cursor !== null);
      return lines;
    },

    playbookPageId,
  };
}

/**
 * The transcript lines the relay keeps for a scripted conversation, where speaker 0 speaks
 * first and so is the wearer. A segment that does not end its turn joins the next one.
 * @param {readonly ScriptedSegment[]} segments
 */
export function expectedTranscript(segments) {
  /** @type {Array<{ speaker: number; text: string }>} */
  const turns = [];
  let open = false;
  for (const { speaker, text, turnEnd } of segments) {
    const last = turns.at(-1);
    if (open && last !== undefined && last.speaker === speaker) last.text = `${last.text} ${text}`;
    else turns.push({ speaker, text });
    open = !turnEnd;
  }
  return turns.map(({ speaker, text }) => `${speaker === 0 ? "Me" : "Them"}: ${text}`);
}

/** @param {string} text */
const comparable = (text) => lensAscii(text).replace(/\s+/g, " ").trim().toLowerCase();

const WRITTEN_LINE = /^[A-Z][a-z]{2} \d{1,2} \([^)]*\): (.+)$/;

/**
 * The lessons a brief page shows under FROM YOUR PLAYBOOK, one per bullet, with a cut-off
 * bullet's ellipsis removed.
 * @param {readonly string[]} body
 */
export function playbookBullets(body) {
  const start = body.indexOf("FROM YOUR PLAYBOOK");
  if (start < 0) return [];
  /** @type {string[]} */
  const bullets = [];
  for (const line of body.slice(start + 1)) {
    if (line.startsWith("- ")) bullets.push(line.slice(2).trim());
    else if (line.startsWith("  ") && bullets.length > 0) {
      bullets[bullets.length - 1] = `${bullets.at(-1)} ${line.trim()}`;
    } else break;
  }
  return bullets.map((bullet) => bullet.replace(/\.\.\.$/, "").trim());
}

/**
 * Whether a bullet on the lens shows one of the playbook lines written to Notion, either whole
 * or as the start of the line or of its lesson.
 * @param {string} bullet
 * @param {readonly string[]} written
 */
export function showsWrittenLesson(bullet, written) {
  const shown = comparable(bullet);
  if (shown.length < 12) return false;
  return written.some((line) => {
    const full = comparable(line);
    const lesson = comparable(WRITTEN_LINE.exec(line.trim())?.[1] ?? line);
    return full.startsWith(shown) || lesson.startsWith(shown) || shown.startsWith(lesson);
  });
}

/** @param {string} text */
const loose = (text) =>
  comparable(text)
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The lens lines whose ellipsis cut a word in half, judged against the source texts they were
 * drawn from: a cut is whole when the words before the ellipsis are followed in a source by
 * the end of a word. A line whose words are not found in any source counts as cut.
 * @param {readonly string[]} lines
 * @param {readonly string[]} sources
 */
export function cutMidWord(lines, sources) {
  const texts = sources.map(loose);
  return lines.filter((line) => {
    if (!line.endsWith("...")) return false;
    const words = loose(line.slice(0, -3).replace(/^\s*[-+] /, ""))
      .split(" ")
      .slice(-4);
    const kept = words.join(" ");
    if (kept === "") return true;
    return !texts.some((text) => {
      for (let at = text.indexOf(kept); at >= 0; at = text.indexOf(kept, at + 1)) {
        const next = text.charAt(at + kept.length);
        const before = at === 0 ? " " : text.charAt(at - 1);
        if (before === " " && (next === "" || next === " ")) return true;
      }
      return false;
    });
  });
}

const DATED_LESSON = /^[A-Z][a-z]{2} \d{1,2} \(/;

/**
 * Bullets that still carry the "Nov 26 (Name): " prefix a written playbook line starts with.
 * @param {readonly string[]} bullets
 */
export const datedLessons = (bullets) => bullets.filter((bullet) => DATED_LESSON.test(bullet));
