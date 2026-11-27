import { type Brief, BriefSchema } from "@backchannel/shared";
import { z } from "zod";
import { keepIfAsked, writeBriefByRules } from "../briefs/draft";
import { briefLessons } from "../briefs/service";
import type { GroundingPort } from "../ports/grounding";
import type { LlmPort } from "../ports/llm";
import { assembleBrief, briefFor, briefInputFor } from "./run";
import type { Scenario } from "./scenario";

// Real briefs, built once per dev scenario the way the product builds them, and kept in the
// repository so every run coaches from the same brief.
export const CachedBriefsSchema = z.object({
  builtAt: z.string(),
  briefModel: z.string(),
  answersModel: z.string(),
  groundingModel: z.string().nullable(),
  briefs: z.array(
    z.object({
      scenarioId: z.string(),
      brief: BriefSchema,
      // Prepared answers the model wrote, those that fit the lens and did not repeat the opener
      // or the ask, and those the profile check kept. attempts counts the writes it took.
      answers: z.object({
        written: z.number().int(),
        fit: z.number().int(),
        supported: z.number().int(),
      }),
      attempts: z.number().int(),
    }),
  ),
});
export type CachedBriefs = z.infer<typeof CachedBriefsSchema>;
export type CachedBrief = CachedBriefs["briefs"][number];

export type BriefWriters = Pick<LlmPort, "writeBrief" | "prepareAnswers">;

// A model that failed falls back to the rules' brief, and its answers come back empty. Neither
// belongs in a cache meant to stand for the product's brief, so either is written again.
export const BRIEF_ATTEMPTS = 3;

// As the brief service does: the brief and its answers written beside each other from the same
// input, the answers kept when they fit the lens and add to the opener and the ask, then
// checked against the wearer's profile.
export async function buildBrief(
  scenario: Scenario,
  writers: BriefWriters,
  grounding: GroundingPort | null,
): Promise<CachedBrief> {
  const input = briefInputFor(scenario);
  const rules = JSON.stringify(writeBriefByRules(input));
  for (let attempt = 1; ; attempt++) {
    grounding?.warm();
    const [draft, written] = await Promise.all([
      writers.writeBrief(input),
      writers.prepareAnswers(input),
    ]);
    const failed = JSON.stringify(draft) === rules || written.length === 0;
    if (failed && attempt < BRIEF_ATTEMPTS) continue;
    const fit = keepIfAsked(written, draft);
    const ifAsked =
      grounding === null || fit.length === 0
        ? fit
        : await grounding.supported(input.profile, input.goal, fit);
    const brief: Brief = {
      ...assembleBrief(scenario, input, { ...draft, lessons: briefLessons(draft.lessons) }),
      ifAsked,
    };
    return {
      scenarioId: scenario.id,
      brief: BriefSchema.parse(brief),
      answers: { written: written.length, fit: fit.length, supported: ifAsked.length },
      attempts: attempt,
    };
  }
}

// The brief the coach gets: the rules' brief, or the cached real one.
export function briefChoice(
  scenario: Scenario,
  choice: "rules" | "real",
  cached: ReadonlyMap<string, Brief>,
): Brief {
  if (choice === "rules") return briefFor(scenario).brief;
  const brief = cached.get(scenario.id);
  if (brief === undefined) throw new Error(`no cached brief for ${scenario.id}; run gym:briefs`);
  return brief;
}
