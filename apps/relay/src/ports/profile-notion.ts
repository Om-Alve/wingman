import type { Fetch } from "./fetch";
import {
  createNotionClient,
  listChildren,
  type NotionBlock,
  type NotionClient,
  type NotionToken,
  pageTitle,
} from "./notion-api";
import type { ProfilePort, WearerProfile } from "./research";

export type NotionProfileOptions = {
  token: NotionToken;
  profilePageId: string;
  playbookPageId: string | null;
  wearerName: string | null;
  fetchImpl: Fetch;
  now: () => Date;
};

export const PROFILE_MAX_CHARS = 6_000;
export const PLAYBOOK_MAX_LESSONS = 20;
export const PROFILE_CACHE_MS = 5 * 60_000;

const WHO_I_AM = "who i am";
const MAX_NAME_WORDS = 4;

const HEADINGS = new Set(["heading_1", "heading_2", "heading_3", "heading_4"]);
const LIST_ITEMS = new Set(["bulleted_list_item", "numbered_list_item"]);
const NESTING = new Set(["toggle", "bulleted_list_item", "numbered_list_item"]);
const PLAIN = new Set(["paragraph", "quote", "callout", "toggle"]);

export type PlacedBlock = NotionBlock & { depth: number };

async function readPage(client: NotionClient, pageId: string): Promise<PlacedBlock[]> {
  const placed: PlacedBlock[] = [];
  for (const block of await listChildren(client, pageId)) {
    placed.push({ ...block, depth: 0 });
    if (!block.hasChildren || !NESTING.has(block.type)) continue;
    for (const child of await listChildren(client, block.id)) placed.push({ ...child, depth: 1 });
  }
  return placed;
}

function lineOf(block: PlacedBlock, number: number): string | null {
  if (HEADINGS.has(block.type) || PLAIN.has(block.type)) return block.text;
  if (block.type === "bulleted_list_item" || block.type === "to_do") return `- ${block.text}`;
  if (block.type === "numbered_list_item") return `${number}. ${block.text}`;
  return null;
}

function cutOnLine(lines: readonly string[], maxChars: number): string {
  let text = "";
  for (const line of lines) {
    const next = text === "" ? line : `${text}\n${line}`;
    if (next.length > maxChars) break;
    text = next;
  }
  return text.trim();
}

export function flattenBlocks(blocks: readonly PlacedBlock[]): string {
  const lines: string[] = [];
  const numbers = new Map<number, number>();
  for (const block of blocks) {
    const number = block.type === "numbered_list_item" ? (numbers.get(block.depth) ?? 0) + 1 : 0;
    numbers.set(block.depth, number);
    for (const deeper of numbers.keys()) if (deeper > block.depth) numbers.delete(deeper);
    if (block.text === "") continue;
    const line = lineOf(block, number);
    if (line === null) continue;
    if (HEADINGS.has(block.type) && lines.length > 0) lines.push("");
    lines.push(`${"  ".repeat(block.depth)}${line}`);
  }
  return cutOnLine(lines, PROFILE_MAX_CHARS);
}

function nameUnderWhoIAm(blocks: readonly PlacedBlock[]): string | null {
  const heading = blocks.findIndex(
    (block) => HEADINGS.has(block.type) && block.text.toLowerCase() === WHO_I_AM,
  );
  if (heading < 0) return null;
  for (const block of blocks.slice(heading + 1)) {
    if (HEADINGS.has(block.type)) return null;
    if (block.type !== "paragraph" || block.text === "") continue;
    const stop = block.text.indexOf(".");
    if (stop < 0) return null;
    const lead = block.text.slice(0, stop).trim();
    const count = lead.split(/\s+/).filter((word) => word !== "").length;
    return count >= 1 && count <= MAX_NAME_WORDS ? lead : null;
  }
  return null;
}

export function playbookLines(blocks: readonly PlacedBlock[]): string[] {
  return blocks
    .filter((block) => block.depth === 0 && LIST_ITEMS.has(block.type) && block.text !== "")
    .map((block) => block.text)
    .reverse()
    .slice(0, PLAYBOOK_MAX_LESSONS);
}

type Entry<T> = { value: T; loadedAt: number };

type Cached<T> = { read(): Promise<T>; invalidate(): void };

function cachedFor<T>(label: string, now: () => Date, load: () => Promise<T>): Cached<T> {
  let entry: Entry<T> | null = null;
  let warned = false;
  const read = async () => {
    const at = now().getTime();
    if (entry !== null && at - entry.loadedAt < PROFILE_CACHE_MS) return entry.value;
    try {
      entry = { value: await load(), loadedAt: at };
      warned = false;
      return entry.value;
    } catch (error) {
      if (entry === null) throw error;
      if (!warned) {
        warned = true;
        console.warn(
          `[relay] notion ${label} refresh failed, using the last good copy: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return entry.value;
    }
  };
  return {
    read,
    invalidate: () => {
      entry = null;
    },
  };
}

export function createNotionProfile(options: NotionProfileOptions): ProfilePort {
  const { token, profilePageId, playbookPageId, wearerName, fetchImpl, now } = options;
  const client = createNotionClient({ token, fetchImpl });

  const profile = cachedFor("profile", now, async (): Promise<WearerProfile | null> => {
    const blocks = await readPage(client, profilePageId);
    const summary = flattenBlocks(blocks);
    if (summary === "") return null;
    const name = wearerName ?? nameUnderWhoIAm(blocks) ?? (await pageTitle(client, profilePageId));
    return { name, summary };
  });

  const playbook: Cached<string[]> =
    playbookPageId === null
      ? { read: async () => [], invalidate: () => undefined }
      : cachedFor("playbook", now, async () =>
          playbookLines(await readPage(client, playbookPageId)),
        );

  return {
    wearerProfile: () => profile.read(),
    playbook: () => playbook.read(),
    invalidatePlaybook: () => playbook.invalidate(),
  };
}
