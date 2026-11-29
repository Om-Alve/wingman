import type { Account, NotionStatus, Usage, UsageKind } from "@wingman/shared";

// What the phone page's account section shows for an account, apart from the fields the wearer
// types in.
export type NotionView = { text: string; action: "connect" | "disconnect" };
export type AccountView = {
  // The Notion page the profile is read from, or null while the typed About you is used.
  profileUrl: string | null;
  notion: NotionView | null;
  usage: string | null;
};

const USAGE_NOUNS: Record<UsageKind, string> = { briefs: "briefs", live_minutes: "live minutes" };

const twoDigits = (value: number): string => String(value).padStart(2, "0");

// The reset is shown in the phone's own time.
export function usageLine(usage: readonly Usage[], resetsAtIso: string): string | null {
  if (usage.length === 0) return null;
  const used = usage.map(({ kind, used, limit }) => `${used} of ${limit} ${USAGE_NOUNS[kind]}`);
  const resets = new Date(resetsAtIso);
  const at = `${twoDigits(resets.getHours())}:${twoDigits(resets.getMinutes())}`;
  return `Today: ${used.join(", ")}. Resets at ${at}.`;
}

export function notionView(notion: NotionStatus): NotionView | null {
  switch (notion.state) {
    case "unavailable":
      return null;
    case "disconnected":
      return {
        text: "Your profile, playbook, conversations and people can live in your own Notion.",
        action: "connect",
      };
    case "expired":
      return {
        text: "Notion needs reconnecting. Until then, About you above is used.",
        action: "connect",
      };
    case "connected":
      return { text: `Connected to ${notion.workspaceName ?? "Notion"}.`, action: "disconnect" };
  }
}

export function accountView(account: Account): AccountView {
  const { notion } = account;
  return {
    profileUrl: notion.state === "connected" ? notion.profileUrl : null,
    notion: notionView(notion),
    usage: usageLine(account.usage, account.usageResetsAtIso),
  };
}

export const CONNECT_POLL_MS = 4000;
export const CONNECT_WAIT_MS = 5 * 60_000;

// Notion sends the browser back to the relay, not to the phone page, so after a connect starts
// the page asks for the account every few seconds until it is connected or the wait runs out.
export function awaitingNotion(
  startedAtMs: number,
  nowMs: number,
  account: Account | null,
): boolean {
  return account?.notion.state !== "connected" && nowMs - startedAtMs < CONNECT_WAIT_MS;
}
