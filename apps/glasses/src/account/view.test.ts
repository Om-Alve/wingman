import type { Account, NotionStatus } from "@wingman/shared";
import { describe, expect, test } from "vitest";
import {
  accountView,
  awaitingConnect,
  CONNECT_WAIT_MS,
  notionView,
  telegramView,
  usageLine,
} from "./view";

const PROFILE_URL = "https://www.notion.so/Profile-abc123";
const CONNECTED: NotionStatus = {
  state: "connected",
  workspaceName: "Om's Notion",
  profileUrl: PROFILE_URL,
};
// 05:30 on the machine running the test, whatever its time zone.
const RESETS_AT_ISO = new Date(2026, 10, 30, 5, 30).toISOString();
const ACCOUNT: Account = {
  name: "Om",
  profile: "I build glasses apps.",
  notion: { state: "disconnected" },
  telegram: { state: "disconnected" },
  usage: [
    { kind: "briefs", used: 3, limit: 20 },
    { kind: "live_minutes", used: 12, limit: 120 },
  ],
  usageResetsAtIso: RESETS_AT_ISO,
};

describe("usageLine", () => {
  test("names each allowance and the reset in local time", () => {
    expect(usageLine(ACCOUNT.usage, RESETS_AT_ISO)).toBe(
      "Today: 3 of 20 briefs, 12 of 120 live minutes. Resets at 05:30.",
    );
  });

  test("a reset in the afternoon is on the 24-hour clock", () => {
    const usage = [{ kind: "briefs" as const, used: 0, limit: 20 }];
    expect(usageLine(usage, new Date(2026, 10, 30, 16, 5).toISOString())).toBe(
      "Today: 0 of 20 briefs. Resets at 16:05.",
    );
  });

  test("no allowances, no line", () => {
    expect(usageLine([], RESETS_AT_ISO)).toBeNull();
  });
});

describe("notionView", () => {
  test("a relay without Notion shows nothing", () => {
    expect(notionView({ state: "unavailable" })).toBeNull();
  });

  test("disconnected offers to connect and says what Notion is for", () => {
    expect(notionView({ state: "disconnected" })).toEqual({
      text: "Your profile, playbook, conversations and people can live in your own Notion.",
      action: "connect",
    });
  });

  test("expired asks to connect again", () => {
    expect(notionView({ state: "expired" })).toEqual({
      text: "Notion needs reconnecting. Until then, About you above is used.",
      action: "connect",
    });
  });

  test("connected names the workspace and offers to disconnect", () => {
    expect(notionView(CONNECTED)).toEqual({
      text: "Connected to Om's Notion.",
      action: "disconnect",
    });
  });

  test("connected to a workspace without a name", () => {
    expect(notionView({ ...CONNECTED, workspaceName: null })).toEqual({
      text: "Connected to Notion.",
      action: "disconnect",
    });
  });
});

describe("telegramView", () => {
  test("a relay without a Telegram bot shows nothing", () => {
    expect(telegramView({ state: "unavailable" })).toBeNull();
  });

  test("disconnected offers to connect and says what Telegram is for", () => {
    expect(telegramView({ state: "disconnected" })).toEqual({
      text: "Get your debrief and follow-ups in Telegram after each conversation.",
      action: "connect",
    });
  });

  test("connected offers to disconnect", () => {
    expect(telegramView({ state: "connected" })).toEqual({
      text: "Connected to Telegram.",
      action: "disconnect",
    });
  });
});

describe("accountView", () => {
  test.each<NotionStatus>([
    { state: "unavailable" },
    { state: "disconnected" },
    { state: "expired" },
  ])("with Notion $state the typed About you is the profile", (notion) => {
    expect(accountView({ ...ACCOUNT, notion }).profileUrl).toBeNull();
  });

  test("with Notion connected the profile is the Notion page", () => {
    expect(accountView({ ...ACCOUNT, notion: CONNECTED })).toEqual({
      profileUrl: PROFILE_URL,
      notion: { text: "Connected to Om's Notion.", action: "disconnect" },
      telegram: {
        text: "Get your debrief and follow-ups in Telegram after each conversation.",
        action: "connect",
      },
      usage: "Today: 3 of 20 briefs, 12 of 120 live minutes. Resets at 05:30.",
    });
  });
});

describe("awaitingConnect", () => {
  const STARTED_MS = 1_000_000;

  test.each<NotionStatus>([{ state: "disconnected" }, { state: "expired" }])(
    "keeps asking while Notion is $state",
    (notion) => {
      expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + 4000, { ...ACCOUNT, notion })).toBe(
        true,
      );
    },
  );

  test("keeps asking while the account has not loaded", () => {
    expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + 4000, null)).toBe(true);
  });

  test("stops once Notion is connected", () => {
    const connected = { ...ACCOUNT, notion: CONNECTED };
    expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + 4000, connected)).toBe(false);
  });

  test("stops after five minutes", () => {
    expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + CONNECT_WAIT_MS - 1, ACCOUNT)).toBe(
      true,
    );
    expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + CONNECT_WAIT_MS, ACCOUNT)).toBe(
      false,
    );
    expect(CONNECT_WAIT_MS).toBe(300_000);
  });

  test("waits for the service that was asked for", () => {
    const telegramConnected: Account = { ...ACCOUNT, telegram: { state: "connected" } };
    expect(awaitingConnect("telegram", STARTED_MS, STARTED_MS + 4000, ACCOUNT)).toBe(true);
    expect(awaitingConnect("telegram", STARTED_MS, STARTED_MS + 4000, telegramConnected)).toBe(
      false,
    );
    expect(awaitingConnect("notion", STARTED_MS, STARTED_MS + 4000, telegramConnected)).toBe(true);
  });
});
