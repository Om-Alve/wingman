import type { AdapterMode, IntroStatus, MeResponse } from "@backchannel/shared";
import { relativeTime } from "./format";

export const INTRO_STATUS_LABELS: Readonly<Record<IntroStatus, string>> = {
  DRAFT: "Draft",
  PENDING_OPT_IN: "Waiting for reply",
  CONNECTED: "Connected",
  DECLINED: "Declined",
};

const ADAPTER_LABELS: Readonly<Record<string, string>> = {
  telegram: "Telegram bot",
  crm: "Notion",
  calendar: "Google Calendar",
  mail: "Gmail",
  llm: "AI",
  stt: "Voice",
};

const ADAPTER_ORDER = Object.keys(ADAPTER_LABELS);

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
