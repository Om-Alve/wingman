export type Meeting = { startsAtIso: string; attendeeName: string; attendeeEmail?: string };

export type HoldInput = { title: string; startIso: string; endIso: string; attendeeEmail?: string };

export interface CalendarPort {
  nextMeeting(uid: string, now: Date): Promise<Meeting | null>;
  isFree(uid: string, startIso: string, endIso: string): Promise<boolean>;
  hold(uid: string, input: HoldInput): Promise<{ eventId: string }>;
}

export type HeldEvent = HoldInput & { eventId: string; uid: string };

export type FakeCalendar = CalendarPort & { readonly events: readonly HeldEvent[] };

const FAKE_MEETING_LEAD_MS = 8 * 60_000;
const FAKE_MEETING_LENGTH_MS = 30 * 60_000;

type Range = { start: number; end: number };

const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end;

const rangeOf = (startIso: string, endIso: string): Range => ({
  start: Date.parse(startIso),
  end: Date.parse(endIso),
});

// demoMeeting invents a meeting with Alex Chen eight minutes from now, for every wearer, so a
// demo has someone to brief. Without it the fake calendar holds only the holds it was given.
export function createFakeCalendar({
  now,
  demoMeeting,
}: {
  now: () => Date;
  demoMeeting: boolean;
}): FakeCalendar {
  const events: HeldEvent[] = [];

  function meetingStart(at: Date): number {
    return at.getTime() + FAKE_MEETING_LEAD_MS;
  }

  function meetings(): Range[] {
    if (!demoMeeting) return [];
    const start = meetingStart(now());
    return [{ start, end: start + FAKE_MEETING_LENGTH_MS }];
  }

  return {
    events,

    async nextMeeting(_uid, at) {
      if (!demoMeeting) return null;
      return {
        startsAtIso: new Date(meetingStart(at)).toISOString(),
        attendeeName: "Alex Chen",
      };
    },

    async isFree(uid, startIso, endIso) {
      const wanted = rangeOf(startIso, endIso);
      const busy = [
        ...meetings(),
        ...events
          .filter((event) => event.uid === uid)
          .map((event) => rangeOf(event.startIso, event.endIso)),
      ];
      return !busy.some((range) => overlaps(range, wanted));
    },

    async hold(uid, input) {
      const eventId = `event_${events.length + 1}`;
      events.push({ eventId, uid, ...input });
      return { eventId };
    },
  };
}
