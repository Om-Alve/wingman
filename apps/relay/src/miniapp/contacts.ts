import { type ContactDossier, type NewContactInput, normalizeHandle } from "@backchannel/shared";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function addedTouchpoint(now: Date): string {
  return `Added ${MONTHS[now.getUTCMonth()]} ${now.getUTCDate()}`;
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

export function newContactDossier(input: NewContactInput, id: string, now: Date): ContactDossier {
  const { name, company, role, telegramHandle, email, note } = input;
  return {
    id,
    name,
    company,
    ...(present(role) ? { role } : {}),
    ...(present(telegramHandle) ? { telegramHandle: normalizeHandle(telegramHandle) } : {}),
    ...(present(email) ? { email } : {}),
    ...(present(note) ? { note } : {}),
    lastTouchpoint: addedTouchpoint(now),
    mutuals: [],
    hooks: [],
    touchpoints: [],
    sources: [],
  };
}
