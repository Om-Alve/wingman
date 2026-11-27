export type Meeting = { startsAtIso: string; attendeeName: string };

export interface CalendarPort {
  nextMeeting(uid: string, now: Date): Promise<Meeting | null>;
}

const FAKE_MEETING_LEAD_MS = 8 * 60_000;

// demoMeeting invents a meeting with Alex Chen eight minutes from now, for every wearer, so a
// demo has someone to brief.
export function createFakeCalendar({ demoMeeting }: { demoMeeting: boolean }): CalendarPort {
  return {
    async nextMeeting(_uid, at) {
      if (!demoMeeting) return null;
      return {
        startsAtIso: new Date(at.getTime() + FAKE_MEETING_LEAD_MS).toISOString(),
        attendeeName: "Alex Chen",
      };
    },
  };
}
