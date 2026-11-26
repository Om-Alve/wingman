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

// The line the debrief writes to the playbook: "Nov 26 (Satya Nadella): <lesson>".
const WRITTEN_LINE = /^([A-Z][a-z]{2}) (\d{1,2}) \(([^)]*)\): (.+)$/;

export type PlaybookLine = { month: number; day: number; about: string; lesson: string };

export function parsePlaybookLine(line: string): PlaybookLine | null {
  const match = WRITTEN_LINE.exec(line.trim());
  if (match === null) return null;
  const [, monthName = "", day = "", about = "", lesson = ""] = match;
  const month = (MONTHS as readonly string[]).indexOf(monthName);
  const dayNumber = Number(day);
  if (month < 0 || dayNumber < 1 || dayNumber > 31) return null;
  return { month: month + 1, day: dayNumber, about, lesson: lesson.trim() };
}

export function lessonText(line: string): string {
  return parsePlaybookLine(line)?.lesson ?? line.trim();
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

// The calendar date written in the ISO string itself, so a zoned time keeps its local day.
export function shortDate(dateIso: string): string {
  const [, , month = "", day = ""] = ISO_DATE.exec(dateIso) ?? [];
  const name = MONTHS[Number(month) - 1];
  if (name === undefined) throw new Error(`Not an ISO date: ${dateIso}`);
  return `${name} ${Number(day)}`;
}

export function formatPlaybookLine(dateIso: string, about: string, lesson: string): string {
  return `${shortDate(dateIso)} (${about}): ${lesson}`;
}

export type PlaybookLesson = { text: string; atIso: string | null };

// A written line carries no year, so it is the latest such date that is not after now.
export function playbookLesson(line: string, now: Date): PlaybookLesson {
  const parsed = parsePlaybookLine(line);
  if (parsed === null) return { text: line.trim(), atIso: null };
  const { month, day, about, lesson } = parsed;
  const thisYear = now.getUTCFullYear();
  const year = Date.UTC(thisYear, month - 1, day) > now.getTime() ? thisYear - 1 : thisYear;
  const atIso = new Date(Date.UTC(year, month - 1, day)).toISOString();
  return { text: about === "" ? lesson : `${lesson} (${about})`, atIso };
}
