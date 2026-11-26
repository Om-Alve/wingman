import { describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createTelegramChatStore } from "../stores/telegram-chats";
import { fakeDeps } from "../testing";
import { type AdapterConfig, createAdapters } from "./adapters";

const OFFLINE: AdapterConfig = {
  telegram: null,
  deepgram: null,
  anthropic: null,
  openAiCompat: null,
  exa: null,
  notion: null,
  x: null,
  publicUrl: null,
};

function socialFor(config: AdapterConfig) {
  const deps = fakeDeps("2026-11-26T09:00:00.000Z");
  const telegramChats = createTelegramChatStore(openDatabase(":memory:"), deps);
  return createAdapters(config, { telegramChats }, deps.now).ports.social;
}

describe("createAdapters social", () => {
  test("with every source fake, X answers with the fixture posts", async () => {
    const posts = await socialFor(OFFLINE).recentPosts({ name: "Tim Cook", company: "Apple" });
    expect(posts.map((post) => post.label)).toEqual(["X, Nov 21", "X, Nov 10"]);
  });

  test("with live Exa research and no X token, X answers with nothing rather than fixtures", async () => {
    const social = socialFor({ ...OFFLINE, exa: { apiKey: "exa-test-key" } });
    expect(await social.recentPosts({ name: "Tim Cook", company: "Apple" })).toEqual([]);
  });
});
