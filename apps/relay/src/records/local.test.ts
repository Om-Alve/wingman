import { beforeEach, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { PLAYBOOK_MAX_LESSONS } from "../ports/profile-notion";
import { createLessonStore } from "../stores/lessons";
import { createProfileStore, type ProfileStore } from "../stores/profiles";
import { fakeDeps } from "../testing";
import { localRecords } from "./local";
import type { RecordsFor } from "./records";

let profiles: ProfileStore;
let records: RecordsFor;

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-29T10:00:00.000Z", { ids: ["u_a", "u_b"] });
  const pairing = createPairing(db, deps);
  pairing.signUp("Ada");
  pairing.signUp("Bo");
  profiles = createProfileStore(db);
  records = localRecords({ profiles, lessons: createLessonStore(db), now: deps.now });
});

test("the profile is what the wearer typed, and nothing until they type it", async () => {
  expect(await records("u_a").profile.wearerProfile("u_a")).toBeNull();
  profiles.save("u_a", { name: "Ada", profile: "I build engines." });
  expect(await records("u_a").profile.wearerProfile("u_a")).toEqual({
    name: "Ada",
    summary: "I build engines.",
  });
  expect(await records("u_b").profile.wearerProfile("u_b")).toBeNull();
});

test("lessons are written as playbook lines and read back newest first, each wearer their own", async () => {
  const ada = records("u_a");
  await ada.lessons.addLessons({
    lessons: ["Ask early.", "Name the decider."],
    dateIso: "2026-11-26T10:00:00+04:00",
    about: "Tim Cook",
  });
  await ada.lessons.addLessons({ lessons: ["Bring numbers."], dateIso: "2026-11-27", about: "Bo" });
  expect(await ada.profile.playbook("u_a")).toEqual([
    "Nov 27 (Bo): Bring numbers.",
    "Nov 26 (Tim Cook): Name the decider.",
    "Nov 26 (Tim Cook): Ask early.",
  ]);
  expect(await records("u_b").profile.playbook("u_b")).toEqual([]);
});

test("the playbook holds the newest lessons up to the limit a brief reads", async () => {
  const lessons = Array.from(
    { length: PLAYBOOK_MAX_LESSONS + 3 },
    (_, index) => `Lesson ${index}.`,
  );
  await records("u_a").lessons.addLessons({ lessons, dateIso: "2026-11-27", about: "Bo" });
  const playbook = await records("u_a").profile.playbook("u_a");
  expect(playbook).toHaveLength(PLAYBOOK_MAX_LESSONS);
  expect(playbook[0]).toBe(`Nov 27 (Bo): Lesson ${PLAYBOOK_MAX_LESSONS + 2}.`);
});

test("the relay keeps no conversation or person pages", () => {
  expect(records("u_a").pages).toBeNull();
});
