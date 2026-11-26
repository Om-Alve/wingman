import type { RadarSnapshot } from "@backchannel/shared";
import type { CalendarPort } from "./ports/calendar";
import type { ContactStore } from "./stores/contacts";
import type { ConversationStore } from "./stores/conversations";

export type RadarDeps = {
  calendar: Pick<CalendarPort, "nextMeeting">;
  contacts: ContactStore;
  conversations: Pick<ConversationStore, "recent">;
};

export async function buildRadar(
  { calendar, contacts, conversations }: RadarDeps,
  uid: string,
  now: Date,
): Promise<RadarSnapshot> {
  const meeting = await calendar.nextMeeting(uid, now);
  const dossier = meeting === null ? undefined : contacts.search(uid, meeting.attendeeName)[0];
  return {
    nextUp:
      meeting === null || dossier === undefined
        ? null
        : { startsAtIso: meeting.startsAtIso, dossier },
    recent: conversations.recent(uid),
  };
}
