import type { AdapterMode, MeResponse, Outcome } from "@backchannel/shared";
import { relativeTime } from "./format";

export const OUTCOME_LABELS: Readonly<Record<Outcome, string>> = {
  achieved: "Got it",
  progress: "Progress",
  missed: "Missed",
  unclear: "Unclear",
};

const ADAPTER_LABELS: Readonly<Record<string, string>> = {
  profile: "Your profile, Notion",
  research: "Web research, Exa",
  social: "X posts",
  llm: "AI",
  stt: "Voice",
  crm: "Notion writes",
  calendar: "Google Calendar",
  telegram: "Telegram bot",
  mail: "Gmail",
};

const ADAPTER_ORDER: readonly string[] = [
  "profile",
  "research",
  "social",
  "llm",
  "stt",
  "crm",
  "calendar",
  "telegram",
];

const MODE_LABELS: Readonly<Record<AdapterMode, string>> = {
  live: "Connected",
  fake: "Demo mode",
};

export type StatusRow = { label: string; value: string };

function glassesValue(devices: MeResponse["devices"], nowMs: number): string {
  if (devices.count === 0) return "Not paired yet";
  const paired = `${devices.count} paired`;
  if (devices.lastSeenAtIso === null) return paired;
  return `${paired}, last seen ${relativeTime(devices.lastSeenAtIso, nowMs)}`;
}

function adapterRank(key: string): number {
  const rank = ADAPTER_ORDER.indexOf(key);
  return rank === -1 ? ADAPTER_ORDER.length : rank;
}

export function statusRows(me: MeResponse, nowMs: number): StatusRow[] {
  const adapters = Object.entries(me.adapters)
    .sort(([a], [b]) => adapterRank(a) - adapterRank(b))
    .map(([key, mode]) => ({ label: ADAPTER_LABELS[key] ?? key, value: MODE_LABELS[mode] }));
  return [{ label: "Glasses", value: glassesValue(me.devices, nowMs) }, ...adapters];
}
