export type Meeting = { startsAtIso: string; attendeeName: string; attendeeEmail?: string };

export interface CalendarPort {
  nextMeeting(uid: string, now: Date): Promise<Meeting | null>;
}

const FAKE_MEETING_LEAD_MS = 8 * 60_000;

export function createFakeCalendar(): CalendarPort {
  return {
    async nextMeeting(_uid, now) {
      return {
        startsAtIso: new Date(now.getTime() + FAKE_MEETING_LEAD_MS).toISOString(),
        attendeeName: "Alex Chen",
      };
    },
  };
}
