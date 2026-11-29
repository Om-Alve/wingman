import { formatPlaybookLine } from "../playbook";
import { PLAYBOOK_MAX_LESSONS } from "../ports/profile-notion";
import type { LessonStore } from "../stores/lessons";
import type { ProfileStore } from "../stores/profiles";
import type { RecordsFor } from "./records";

export type LocalRecordsDeps = { profiles: ProfileStore; lessons: LessonStore; now: () => Date };

// The records of a wearer without Notion: the profile they typed and the lessons their debriefs
// wrote, both kept by the relay. A wearer who has typed nothing has no profile.
export function localRecords({ profiles, lessons, now }: LocalRecordsDeps): RecordsFor {
  return (uid) => ({
    profile: {
      async wearerProfile() {
        const typed = profiles.get(uid);
        if (typed === null || typed.profile === "") return null;
        return { name: typed.name, summary: typed.profile };
      },
      playbook: async () => lessons.newest(uid, PLAYBOOK_MAX_LESSONS),
      invalidatePlaybook: () => undefined,
    },
    lessons: {
      async addLessons({ lessons: added, dateIso, about }) {
        lessons.add(
          uid,
          added.map((lesson) => formatPlaybookLine(dateIso, about, lesson)),
          now(),
        );
      },
    },
    pages: null,
  });
}
