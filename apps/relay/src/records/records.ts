import type { CrmPort } from "../ports/crm";
import type { ProfilePort } from "../ports/research";

// Where one wearer's own records are kept. Briefs and cues read the profile and the playbook, and
// a debrief adds lessons to the playbook. Only Notion keeps conversations and people as pages, so
// pages is null for a wearer whose records the relay keeps.
export type Records = {
  profile: ProfilePort;
  lessons: Pick<CrmPort, "addLessons">;
  pages: Pick<CrmPort, "saveConversation" | "upsertPerson"> | null;
};

export type RecordsFor = (uid: string) => Records;

// One profile port over every wearer's records, for the services that read by uid.
export function profileOver(records: RecordsFor): ProfilePort {
  return {
    wearerProfile: (uid) => records(uid).profile.wearerProfile(uid),
    playbook: (uid) => records(uid).profile.playbook(uid),
    invalidatePlaybook: (uid) => records(uid).profile.invalidatePlaybook(uid),
  };
}
