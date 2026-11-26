const SECOND_MS = 1000;
const MINUTE_S = 60;
const HOUR_S = 60 * MINUTE_S;
const DAY_S = 24 * HOUR_S;

export function secondsUntil(iso: string, nowMs: number): number {
  return Math.ceil((Date.parse(iso) - nowMs) / SECOND_MS);
}

export function countdownText(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Expired";
  const minutes = Math.floor(secondsLeft / MINUTE_S);
  const seconds = String(secondsLeft % MINUTE_S).padStart(2, "0");
  return `Expires in ${minutes}:${seconds}`;
}

export function relativeTime(iso: string, nowMs: number): string {
  const elapsed = Math.floor((nowMs - Date.parse(iso)) / SECOND_MS);
  if (elapsed < MINUTE_S) return "just now";
  if (elapsed < HOUR_S) return `${Math.floor(elapsed / MINUTE_S)} min ago`;
  if (elapsed < DAY_S) return `${Math.floor(elapsed / HOUR_S)} h ago`;
  const days = Math.floor(elapsed / DAY_S);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function groupCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function shortDate(iso: string): string {
  return SHORT_DATE.format(new Date(iso));
}

export function minutesText(minutes: number): string {
  return minutes < 1 ? "Under a minute" : `${minutes} min`;
}
