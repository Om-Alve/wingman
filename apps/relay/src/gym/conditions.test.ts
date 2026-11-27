import { expect, test } from "vitest";
import {
  applyNoise,
  isInTime,
  mangleName,
  noiseLevelOf,
  REPLY_DELAYS_MS,
  replyDelayMs,
  soundAlike,
  speakerConditionOf,
  voiceId,
} from "./conditions";
import { seeded } from "./random";
import { QUICK_IDS } from "./scenario";

const SENTENCES = [
  "So we shipped the pilot to four clinics and cut review time by thirty percent.",
  "Kiran said the Edgewire team saw bursts of agent traffic every morning.",
  "Honestly I think the budget for the contract renewal is the real problem here.",
  "We measured weekly forecasting errors across eighteen months of public data.",
];

test("clean ids give the first voice 0 and the second 1 for the whole conversation", () => {
  const ids = [0, 1, 2, 3, 6, 7].map((turn) =>
    voiceId("clean", turn, turn % 2 === 0 ? "counterpart" : "wearer", "counterpart"),
  );
  expect(ids).toEqual([0, 1, 0, 1, 0, 1]);
});

test("merged ids give both people the second label after the first turn", () => {
  const ids = [0, 1, 2, 3, 4].map((turn) =>
    voiceId("merged", turn, turn % 2 === 0 ? "wearer" : "counterpart", "wearer"),
  );
  expect(ids).toEqual([0, 1, 1, 1, 1]);
});

test("drifting ids move the wearer to a third label from turn 5 on", () => {
  const ids = [0, 1, 2, 3, 4, 5, 6, 7].map((turn) =>
    voiceId("drifting", turn, turn % 2 === 0 ? "wearer" : "counterpart", "wearer"),
  );
  expect(ids).toEqual([0, 1, 0, 1, 0, 1, 2, 1]);
});

test("conditions are fixed by the id", () => {
  expect(QUICK_IDS.map((id) => [id, speakerConditionOf(id), noiseLevelOf(id)])).toEqual([
    ["internship-ask-1", "merged", "none"],
    ["internship-ask-2", "clean", "light"],
    ["job-interview-1", "clean", "light"],
    ["job-interview-2", "clean", "none"],
    ["seed-pitch-1", "merged", "none"],
    ["seed-pitch-2", "clean", "light"],
    ["sales-first-call-1", "clean", "none"],
    ["sales-first-call-2", "drifting", "light"],
    ["unhappy-renewal-1", "clean", "heavy"],
    ["unhappy-renewal-2", "drifting", "light"],
    ["raise-request-1", "clean", "heavy"],
    ["raise-request-2", "clean", "none"],
    ["research-position-1", "clean", "light"],
    ["research-position-2", "merged", "light"],
    ["conference-collaborator-1", "clean", "heavy"],
    ["conference-collaborator-2", "clean", "light"],
    ["founder-recruiting-1", "merged", "light"],
    ["founder-recruiting-2", "merged", "heavy"],
    ["partnership-ask-1", "drifting", "light"],
    ["partnership-ask-2", "drifting", "heavy"],
    ["hard-feedback-1", "clean", "none"],
    ["hard-feedback-2", "merged", "none"],
    ["mentor-ask-1", "drifting", "light"],
    ["mentor-ask-2", "merged", "heavy"],
  ]);
});

test("no noise leaves the text alone", () => {
  const random = seeded("noise:fixture");
  expect(SENTENCES.map((sentence) => applyNoise(sentence, "none", random))).toEqual(SENTENCES);
});

test("light noise replaces about one content word in fifteen, seeded", () => {
  const random = seeded("noise:fixture");
  expect(SENTENCES.map((sentence) => applyNoise(sentence, "light", random))).toEqual([
    "So we shipped the pilot to four clinics and cut review time by thirty percent.",
    "Kiran said the Edgewire team saw bursts of agent traffic every morning.",
    "Honestly I think the budget for the contract renewal is the real problem here.",
    "We measured weekly forecasting errors across eighteen months of public date.",
  ]);
});

test("heavy noise replaces more words, mangles names, and drops sentence starts, seeded", () => {
  const random = seeded("noise:fixture");
  expect(SENTENCES.map((sentence) => applyNoise(sentence, "heavy", random))).toEqual([
    "So we shipped the pilot to four clinics and cut review time by thirty percent.",
    "Kiran said the Edgewire team saw bursts of agent traffic every morning.",
    "Honestly I think the budget for the contract removal is the real problem here.",
    "We measured weekly forecasting errors across eighteen months of public date.",
  ]);
  const opening = "Well our team at TurboML shipped the review pilot in four weeks.";
  expect(applyNoise(opening, "heavy", seeded("drop:4"))).toBe(
    "team at TurboML shipped the review pilot in four weeks.",
  );
  expect(applyNoise(opening, "heavy", seeded("drop:38"))).toBe(
    "our team at TurboML chipped the review pilot in for weeks.",
  );
  expect(applyNoise(opening, "heavy", seeded("drop:1"))).toBe(
    "Well our team at turbo ml shipped the review pile it in four weeks.",
  );
});

test("sound-alike words come from the table, else a plural loses its s", () => {
  expect(soundAlike("Pilot")).toBe("Pile it");
  expect(soundAlike("renewal")).toBe("removal");
  expect(soundAlike("clinics")).toBe("clinic");
  expect(soundAlike("business")).toBe("business");
  expect(soundAlike("forecasting")).toBe("forecasting");
  expect(mangleName("TurboML")).toBe("turbo ml");
  expect(mangleName("Edgewire")).toBe("Edge wire");
  expect(mangleName("Kiran")).toBe("");
});

test("reply delays average 1.35 s and span 0.4 to 4 s, seeded", () => {
  const total = REPLY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
  expect(total / REPLY_DELAYS_MS.length).toBe(1350);
  expect([Math.min(...REPLY_DELAYS_MS), Math.max(...REPLY_DELAYS_MS)]).toEqual([400, 4000]);
  const random = seeded("delay:x");
  expect([1, 2, 3, 4, 5].map(() => replyDelayMs(random))).toEqual([1400, 1500, 1500, 1800, 4000]);
});

test("a cue is in time up to the reply delay plus 1.5 s", () => {
  expect(isInTime(2_800, 1_300)).toBe(true);
  expect(isInTime(2_801, 1_300)).toBe(false);
  expect(isInTime(1_000, 400)).toBe(true);
  expect(isInTime(5_600, 4_000)).toBe(false);
});
