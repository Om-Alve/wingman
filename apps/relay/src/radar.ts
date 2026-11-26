import type { RadarSnapshot } from "@backchannel/shared";
import type { CalendarPort } from "./ports/calendar";
import type { ContactStore } from "./stores/contacts";
import type { ConversationStore } from "./stores/conversations";
import type { IntroStore } from "./stores/intros";

export type RadarDeps = {
  calendar: Pick<CalendarPort, "nextMeeting">;
  contacts: ContactStore;
  intros: IntroStore;
  conversations: Pick<ConversationStore, "recent">;
};

export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function buildRadar(
  { calendar, contacts, intros, conversations }: RadarDeps,
  uid: string,
  now: Date,
): Promise<RadarSnapshot> {
  const meeting = await calendar.nextMeeting(uid, now);
  const dossier = meeting === null ? undefined : contacts.search(uid, meeting.attendeeName)[0];
  const { pending, connectedToday } = intros.radarCounts(uid, startOfUtcDay(now).toISOString());
  return {
    nextUp:
      meeting === null || dossier === undefined
        ? null
        : { startsAtIso: meeting.startsAtIso, dossier },
    pendingIntros: pending,
    connectedToday,
    recent: conversations.recent(uid),
  };
}
