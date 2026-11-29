import { expect, test } from "vitest";
import { createNotionClient } from "../ports/notion-api";
import { createFakeNotion, type FakeNotion } from "./fake-notion";
import { exchangeCode } from "./oauth";
import { profileParagraphs, setUpWorkspace } from "./workspace";

const OAUTH = { clientId: "client", clientSecret: "secret", publicUrl: "https://relay.example" };

async function signedIn(notion: FakeNotion) {
  const { accessToken } = await exchangeCode(OAUTH, notion.code, notion.fetchImpl);
  return createNotionClient({ token: accessToken, fetchImpl: notion.fetchImpl });
}

const childrenOf = (notion: FakeNotion, title: string) =>
  notion.page(title)?.children.map((block) => `${block.type} ${block.text}`);

test("a first sign-in makes a Wingman page holding the typed profile, a playbook, and both databases", async () => {
  const notion = createFakeNotion();
  const workspace = await setUpWorkspace(await signedIn(notion), "I am Ada.\n\nI build engines.");

  expect(childrenOf(notion, "Wingman")).toEqual([
    "child_page About me",
    "child_page Playbook",
    "child_database Conversations",
    "child_database People",
  ]);
  expect(childrenOf(notion, "About me")).toEqual([
    "paragraph I am Ada.",
    "paragraph I build engines.",
  ]);
  const made = notion.calls.find((call) => call.method === "POST" && call.path === "/pages");
  expect(made?.body).toMatchObject({ parent: { type: "workspace", workspace: true } });
  expect(workspace).toEqual({
    profilePageId: notion.page("About me")?.id,
    profileUrl: notion.page("About me")?.url,
    playbookPageId: notion.page("Playbook")?.id,
    conversationsDataSourceId: expect.stringMatching(/^ds_/),
    peopleDataSourceId: expect.stringMatching(/^ds_/),
  });
});

test("a second sign-in finds everything the first made, and never rewrites the profile page", async () => {
  const notion = createFakeNotion();
  const first = await setUpWorkspace(await signedIn(notion), "I am Ada.");
  const pages = notion.pages().length;
  const second = await setUpWorkspace(await signedIn(notion), "Typed later, and not written.");

  expect(second).toEqual(first);
  expect(notion.pages()).toHaveLength(pages);
  expect(childrenOf(notion, "About me")).toEqual(["paragraph I am Ada."]);
});

test("a wearer who typed nothing gets an empty profile page to write in", async () => {
  const notion = createFakeNotion();
  await setUpWorkspace(await signedIn(notion), "");
  expect(childrenOf(notion, "About me")).toEqual([]);
});

test("a typed line longer than Notion takes in one piece of text is split, not cut", () => {
  const paragraphs = profileParagraphs(`${"a".repeat(4_100)}\n\n short `);
  const contents = paragraphs.map(
    (block) => JSON.stringify(block).match(/"content":"([^"]*)"/)?.[1] ?? "",
  );
  expect(contents.map((content) => content.length)).toEqual([2_000, 2_000, 100, 5]);
  expect(contents[3]).toBe("short");
});
