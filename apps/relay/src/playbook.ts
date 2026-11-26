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
