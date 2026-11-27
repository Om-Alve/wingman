import { type RadarSnapshot, STAGED_BRIEFS_MAX, stagedBrief } from "@backchannel/shared";
import type { CalendarPort } from "./ports/calendar";
import type { BriefStore } from "./stores/briefs";
import type { ContactStore } from "./stores/contacts";
import type { ConversationStore } from "./stores/conversations";

export type RadarDeps = {
  calendar: Pick<CalendarPort, "nextMeeting">;
  contacts: ContactStore;
  conversations: Pick<ConversationStore, "recent">;
  briefStore: Pick<BriefStore, "listRecent">;
};

// Every stored brief is ready to open, whether it was typed on the phone or spoken.
export async function buildRadar(
  { calendar, contacts, conversations, briefStore }: RadarDeps,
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
    staged: briefStore.listRecent(uid, STAGED_BRIEFS_MAX).map(stagedBrief),
  };
}
