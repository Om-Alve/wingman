// The simulated wearer's own record as a person under pressure can call it to mind: every
// experience is there, and the exact figures, names, and dates are not. Only the lens supplies
// those. Written once per scenario by a strong model and kept in the repository, so every run
// and both policies give the wearer the same text.
import { z } from "zod";
import type { Scenario } from "./scenario";
import { toAscii } from "./words";

export const CachedRecallsSchema = z.object({
  builtAt: z.string(),
  model: z.string(),
  recalls: z.array(
    z.object({
      scenarioId: z.string(),
      recall: z.string(),
      // How many rewrites it took to get one the checks kept.
      attempts: z.number().int(),
    }),
  ),
});
export type CachedRecalls = z.infer<typeof CachedRecallsSchema>;
export type CachedRecall = CachedRecalls["recalls"][number];

export const RECALL_SYSTEM = [
  "You rewrite a person's profile as that person can call it to mind in the middle of a face-to-face conversation that matters to them.",
  "Under pressure a person still knows what they did and roughly how it went. The exact figures, names, and dates escape them.",
  "",
  "What stays:",
  "- Every heading, in the same order, and under it every experience, skill, project, result, and stated gap, in the same order and in the first person.",
  "- What each thing was, what the person did, and which way each result went: better or worse, more or fewer, sooner or later.",
  "- The person's own name, and the name and organisation of the person they are talking to, who is in front of them.",
  "",
  "What goes, each replaced by the vague form a nervous speaker falls back on:",
  '- Every exact figure, percentage, count, age, price, date, year, and duration, whether the profile writes it in digits or in words: "about a fifth", "a few weeks", "a couple of years ago", "a handful of people".',
  '- Every other proper name of a tool, product, client, employer, school, organisation, place, or person: "a scheduling tool", "one of our bigger clients", "the agency I work for", "the city I live in".',
  "",
  "Write no number in digits. Add nothing the profile does not say, and leave no experience out, so the rewrite is about as long as the profile.",
  "Plain ASCII, with the profile's line breaks.",
].join("\n");

// problem is what was wrong with the rewrite before this one, when there was one.
export function recallMessage(scenario: Scenario, problem: string | null): string {
  const { counterpart, wearer } = scenario;
  return [
    `The person: ${wearer.name}.`,
    `They are talking to: ${counterpart.name}, ${counterpart.role} at ${counterpart.company}.`,
    "",
    "Their profile:",
    wearer.profile,
    ...(problem === null ? [] : ["", `Your last rewrite ${problem}. Write it again.`]),
  ].join("\n");
}

// A number as written: a run of digits, with a point or a comma allowed between digits, so
// 1,280 and 4.5 are one number each and 18 is not found inside 2018. A digit run that follows a
// letter, as in B2B, is part of a word and not a number.
export function numbersIn(text: string): string[] {
  return text.match(/(?<![A-Za-z\d]|\d[.,])\d+(?:[.,]\d+)*/g) ?? [];
}

// What code can hold a rewrite to: it kept the substance, and it repeats no number the profile
// writes in digits. That a number spelled in words or a proper name is gone is the model's job,
// from the prompt. No list of names and no rule about capital letters could tell a client from
// the first word of a sentence.
export function recallProblem(profile: string, recall: string): string | null {
  if (recall === "") return "was empty";
  if (recall.length < profile.length / 2) {
    return "was shorter than half the profile, so it left out what the profile holds";
  }
  const written = new Set(numbersIn(profile));
  const repeated = [...new Set(numbersIn(recall).filter((number) => written.has(number)))];
  return repeated.length === 0
    ? null
    : `repeated these numbers from the profile: ${repeated.join(", ")}`;
}

export const RECALL_ATTEMPTS = 3;

export type RecallWriter = (system: string, user: string) => Promise<string>;

export async function buildRecall(scenario: Scenario, write: RecallWriter): Promise<CachedRecall> {
  let problem: string | null = null;
  for (let attempt = 1; attempt <= RECALL_ATTEMPTS; attempt++) {
    const recall = toAscii(await write(RECALL_SYSTEM, recallMessage(scenario, problem)));
    problem = recallProblem(scenario.wearer.profile, recall);
    if (problem === null) return { scenarioId: scenario.id, recall, attempts: attempt };
  }
  throw new Error(
    `no recall for ${scenario.id} after ${RECALL_ATTEMPTS} attempts: the last rewrite ${problem}`,
  );
}

// What the simulated wearer is given as its own record. There is no fallback to the profile,
// which would give the wearer every figure the lens is there to supply.
export function recallFor(scenario: Scenario, recalls: ReadonlyMap<string, string>): string {
  const recall = recalls.get(scenario.id);
  if (recall === undefined) throw new Error(`no recall for ${scenario.id}; run gym:recall`);
  return recall;
}
