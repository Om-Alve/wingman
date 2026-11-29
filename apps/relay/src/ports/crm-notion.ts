import type { Outcome } from "@wingman/shared";
import { z } from "zod";
import { formatPlaybookLine, shortDate } from "../playbook";
import type {
  ConversationTurn,
  CrmPort,
  SaveConversationInput,
  SavedPage,
  UpsertPersonInput,
} from "./crm";
import { noteLine } from "./crm";
import type { Fetch } from "./fetch";
import { createNotionClient, type NotionClient, type NotionToken } from "./notion-api";

export type NotionCrmOptions = {
  token: NotionToken;
  fetchImpl: Fetch;
  conversationsDataSourceId: string;
  peopleDataSourceId: string;
  playbookPageId: string;
  testPrefix: string;
};

// Request limits from developers.notion.com/reference/request-limits: 2000 characters per rich
// text content, 100 elements per array, including the children of one request.
export const NOTION_LIMITS = {
  textChars: 2_000,
  richTextItems: 100,
  childrenPerRequest: 100,
} as const;

// Our own cap on a conversation page, so a long talk costs at most three requests.
export const CONVERSATION_MAX_BLOCKS = 300;

export type RichText = Array<{ type: "text"; text: { content: string } }>;

type PageMention = { type: "mention"; mention: { type: "page"; page: { id: string } } };

export type BlockRequest =
  | { type: "heading_2"; heading_2: { rich_text: RichText } }
  | { type: "paragraph"; paragraph: { rich_text: RichText } }
  | {
      type: "bulleted_list_item";
      bulleted_list_item: { rich_text: Array<RichText[number] | PageMention> };
    };

const OUTCOME_OPTIONS: Record<Outcome, string> = {
  achieved: "Achieved",
  progress: "Progress",
  missed: "Missed",
  unclear: "Unclear",
};

const SPEAKER_PREFIX: Record<ConversationTurn["speaker"], string> = {
  me: "Me",
  them: "Them",
  unknown: "?",
};

const CreatedPageSchema = z.object({ id: z.string(), url: z.string().nullish() });

const PersonQuerySchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      url: z.string().nullish(),
      properties: z.object({
        Notes: z.object({ rich_text: z.array(z.object({ plain_text: z.string() })) }).optional(),
      }),
    }),
  ),
});

export function richText(content: string): RichText {
  const parts: RichText = [];
  for (let start = 0; start < content.length; start += NOTION_LIMITS.textChars) {
    if (parts.length === NOTION_LIMITS.richTextItems) break;
    parts.push({
      type: "text",
      text: { content: content.slice(start, start + NOTION_LIMITS.textChars) },
    });
  }
  return parts;
}

const heading = (text: string): BlockRequest => ({
  type: "heading_2",
  heading_2: { rich_text: richText(text) },
});

const paragraph = (text: string): BlockRequest => ({
  type: "paragraph",
  paragraph: { rich_text: richText(text) },
});

const bullet = (text: string): BlockRequest => ({
  type: "bulleted_list_item",
  bulleted_list_item: { rich_text: richText(text) },
});

// The person's page lists each saved conversation as a dated link to its page.
export function conversationLink(lastMetIso: string, conversationPageId: string): BlockRequest {
  return {
    type: "bulleted_list_item",
    bulleted_list_item: {
      rich_text: [
        { type: "text", text: { content: `${shortDate(lastMetIso)}: ` } },
        { type: "mention", mention: { type: "page", page: { id: conversationPageId } } },
      ],
    },
  };
}

function section(title: string, blocks: BlockRequest[]): BlockRequest[] {
  return blocks.length === 0 ? [] : [heading(title), ...blocks];
}

export function conversationBlocks({ debrief, turns }: SaveConversationInput): BlockRequest[] {
  const promised = debrief.commitments.map(({ owner, text }) =>
    bullet(`${owner === "me" ? "Me" : "Them"}: ${text}`),
  );
  const head = [
    ...section("Recap", [paragraph(debrief.recap)]),
    ...section("Went well", debrief.wentWell.map(bullet)),
    ...section("Do differently", debrief.improve.map(bullet)),
    ...section("Promised", promised),
    ...section("Next step", debrief.nextStep === "" ? [] : [paragraph(debrief.nextStep)]),
    ...section("Lessons", debrief.lessons.map(bullet)),
    heading("Transcript"),
  ];
  const room = CONVERSATION_MAX_BLOCKS - head.length;
  const lines = turns.map(({ speaker, text }) => paragraph(`${SPEAKER_PREFIX[speaker]}: ${text}`));
  if (lines.length <= room) return [...head, ...lines];
  const kept = room - 1;
  const omitted = lines.length - kept;
  return [
    ...head,
    ...lines.slice(0, kept),
    paragraph(`${omitted} more turn${omitted === 1 ? "" : "s"} omitted.`),
  ];
}

// Keeps the newest dated lines that fit in one rich text item.
export function appendNote(existing: string, line: string): string {
  const lines = [...existing.split("\n").filter((kept) => kept.trim() !== ""), line];
  while (lines.length > 1 && lines.join("\n").length > NOTION_LIMITS.textChars) lines.shift();
  return lines.join("\n").slice(0, NOTION_LIMITS.textChars);
}

function batches<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size)
    out.push(items.slice(start, start + size));
  return out;
}

function savedPage(response: unknown): SavedPage {
  const page = CreatedPageSchema.safeParse(response);
  if (!page.success) throw new Error("Notion: 200 with an unexpected page");
  return { pageId: page.data.id, url: page.data.url ?? null };
}

const title = (content: string) => ({ title: richText(content) });
const text = (content: string) => ({ rich_text: richText(content) });

function personFilter(name: string, company: string) {
  const byName = { property: "Name", title: { equals: name } };
  return company === ""
    ? byName
    : { and: [byName, { property: "Company", rich_text: { equals: company } }] };
}

export function createNotionCrm(options: NotionCrmOptions): CrmPort {
  const { conversationsDataSourceId, peopleDataSourceId, playbookPageId, testPrefix } = options;
  const client: NotionClient = createNotionClient(options);

  async function appendChildren(blockId: string, children: readonly BlockRequest[]) {
    for (const batch of batches(children, NOTION_LIMITS.childrenPerRequest)) {
      await client.patch(`/blocks/${blockId}/children`, { children: batch });
    }
  }

  async function findPerson(name: string, company: string) {
    const found = PersonQuerySchema.safeParse(
      await client.post(`/data_sources/${peopleDataSourceId}/query`, {
        filter: personFilter(name, company),
        page_size: 1,
      }),
    );
    if (!found.success) throw new Error("Notion: 200 with an unexpected query result");
    return found.data.results[0] ?? null;
  }

  function personProperties(input: UpsertPersonInput, notes: string) {
    return {
      ...(input.company === "" ? {} : { Company: text(input.company) }),
      Headline: text(input.headline),
      LinkedIn: { url: input.linkedinUrl },
      "Last Met": { date: { start: input.lastMetIso } },
      Notes: text(notes),
    };
  }

  async function linkConversation(
    { lastMetIso, conversationPageId }: UpsertPersonInput,
    page: SavedPage,
  ) {
    if (conversationPageId === null) return;
    await appendChildren(page.pageId, [conversationLink(lastMetIso, conversationPageId)]);
  }

  return {
    async saveConversation(input) {
      const [first = [], ...rest] = batches(
        conversationBlocks(input),
        NOTION_LIMITS.childrenPerRequest,
      );
      const page = savedPage(
        await client.post("/pages", {
          parent: { type: "data_source_id", data_source_id: conversationsDataSourceId },
          properties: {
            Name: title(`${testPrefix}${input.title}`),
            Person: text(input.person),
            Company: text(input.company),
            Goal: text(input.goal),
            Outcome: { select: { name: OUTCOME_OPTIONS[input.outcome] } },
            Date: { date: { start: input.dateIso } },
            Minutes: { number: input.minutes },
          },
          children: first,
        }),
      );
      await appendChildren(page.pageId, rest.flat());
      return page;
    },

    async upsertPerson(input) {
      const line = noteLine(input.lastMetIso, input.note);
      const name = `${testPrefix}${input.name}`;
      const existing = await findPerson(name, input.company);
      if (existing !== null) {
        const notes = (existing.properties.Notes?.rich_text ?? [])
          .map((part) => part.plain_text)
          .join("");
        await client.patch(`/pages/${existing.id}`, {
          properties: personProperties(input, appendNote(notes, line)),
        });
        const page = { pageId: existing.id, url: existing.url ?? null };
        await linkConversation(input, page);
        return page;
      }
      const page = savedPage(
        await client.post("/pages", {
          parent: { type: "data_source_id", data_source_id: peopleDataSourceId },
          properties: { Name: title(name), ...personProperties(input, appendNote("", line)) },
        }),
      );
      await linkConversation(input, page);
      return page;
    },

    async addLessons({ lessons, dateIso, about }) {
      await appendChildren(
        playbookPageId,
        lessons.map((lesson) =>
          bullet(formatPlaybookLine(dateIso, `${testPrefix}${about}`, lesson)),
        ),
      );
    },
  };
}
