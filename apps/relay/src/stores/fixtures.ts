import type { ContactDossier } from "@backchannel/shared";
import type { StoreDeps } from "./deps";

export const ELENA: ContactDossier = {
  id: "c_elena",
  name: "Elena Volkova",
  company: "TonX",
  role: "Head of Partnerships",
  telegramHandle: "elena_tonx",
  email: "elena@tonx.io",
  lastTouchpoint: "Met at TOKEN2049 Dubai",
  mutuals: ["Alex Chen"],
  hooks: ["Hiring a growth lead"],
  touchpoints: ["2026-10-02 coffee in Dubai"],
  sources: ["telegram", "notion"],
};

export const ALEX: ContactDossier = {
  id: "c_alex",
  name: "Alex Chen",
  company: "Lumen Labs",
  telegramHandle: "alexchen",
  lastTouchpoint: "Demo day pitch",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["telegram"],
};

export const BORIS: ContactDossier = {
  id: "c_boris",
  name: "Boris Ivanov",
  company: "TonX",
  lastTouchpoint: "Intro call",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["notion"],
};

export function fakeDeps(
  startIso: string,
  ids: readonly string[] = [],
): StoreDeps & {
  setNow(iso: string): void;
} {
  let now = new Date(startIso);
  let next = 0;
  return {
    now: () => now,
    newId: () => ids[next++] ?? `id_${next}`,
    setNow(iso) {
      now = new Date(iso);
    },
  };
}
