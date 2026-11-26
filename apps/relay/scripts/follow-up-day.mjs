const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DUBAI_OFFSET_HOURS = 4;
const HOUR_MS = 3_600_000;

const pad = (value) => String(value).padStart(2, "0");

// Dubai keeps UTC+4 all year. Three days ahead is never today or tomorrow, so 11:00 that day is
// the next such time after now and clear of the fake calendar's next meeting.
export function dubaiDayAhead(now, days = 3) {
  const dubai = new Date(now.getTime() + DUBAI_OFFSET_HOURS * HOUR_MS);
  const day = new Date(
    Date.UTC(dubai.getUTCFullYear(), dubai.getUTCMonth(), dubai.getUTCDate() + days),
  );
  const date = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
  return { weekday: WEEKDAYS[day.getUTCDay()], startIso: `${date}T11:00:00+04:00` };
}
