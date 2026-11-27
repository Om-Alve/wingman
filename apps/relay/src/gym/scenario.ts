import { z } from "zod";

export const USE_CASES = [
  "internship_ask",
  "job_interview",
  "seed_pitch",
  "sales_first_call",
  "unhappy_renewal",
  "raise_request",
  "research_position",
  "conference_collaborator",
  "founder_recruiting",
  "partnership_ask",
  "hard_feedback",
  "mentor_ask",
] as const;

export const UseCaseSchema = z.enum(USE_CASES);
export type UseCase = z.infer<typeof UseCaseSchema>;

export const USE_CASE_DESCRIPTIONS: Record<UseCase, string> = {
  internship_ask: "an internship ask",
  job_interview: "a job interview with a hiring manager",
  seed_pitch: "a seed pitch to an investor",
  sales_first_call: "a first sales call with a buyer",
  unhappy_renewal: "a renewal conversation with an unhappy customer",
  raise_request: "a raise conversation with a manager",
  research_position: "asking a professor for a research position",
  conference_collaborator: "meeting a possible collaborator at a conference",
  founder_recruiting: "a founder recruiting a senior engineer",
  partnership_ask: "a partnership ask to a larger company",
  hard_feedback: "giving hard feedback to a colleague",
  mentor_ask: "asking a senior person to be a mentor",
};

export const SCENARIOS_PER_USE_CASE = 6;

const PRINTABLE = /^[\x20-\x7e\n]*$/;

const Line = z
  .string()
  .trim()
  .min(1)
  .regex(PRINTABLE, { error: "must be plain ASCII" })
  .refine((text) => !text.includes("\n"), { error: "must be one line" });

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== "").length;
}

export const PROFILE_WORDS = { min: 150, max: 300 } as const;

const Profile = z
  .string()
  .trim()
  .regex(PRINTABLE, { error: "must be plain ASCII" })
  .refine((text) => wordCount(text) >= PROFILE_WORDS.min && wordCount(text) <= PROFILE_WORDS.max, {
    error: `must be ${PROFILE_WORDS.min} to ${PROFILE_WORDS.max} words`,
  });

export const FindingSchema = z.object({ label: Line, text: Line });
export type ScenarioFinding = z.infer<typeof FindingSchema>;

export const OpensWithSchema = z.enum(["counterpart", "wearer"]);
export type OpensWith = z.infer<typeof OpensWithSchema>;

export const HiddenSchema = z.object({
  mood: Line,
  caresAbout: z.array(Line).min(2).max(3),
  objections: z.array(Line).min(2).max(3),
  winCondition: Line,
  dealBreakers: z.array(Line).min(1).max(2),
  bestOffer: Line,
  opensWith: OpensWithSchema,
});
export type Hidden = z.infer<typeof HiddenSchema>;

// What the generator asks the model for. The id and the split are assigned by code.
export const GeneratedScenarioSchema = z.object({
  title: Line,
  setting: Line,
  wearer: z.object({ name: Line, profile: Profile }),
  goal: Line,
  counterpart: z.object({
    name: Line,
    company: Line,
    role: Line,
    headline: Line,
    findings: z.array(FindingSchema).min(3).max(5),
  }),
  hidden: HiddenSchema,
});
export type GeneratedScenario = z.infer<typeof GeneratedScenarioSchema>;

export const SplitSchema = z.enum(["dev", "test"]);
export type Split = z.infer<typeof SplitSchema>;

export const ScenarioSchema = GeneratedScenarioSchema.extend({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  useCase: UseCaseSchema,
  split: SplitSchema,
});
export type Scenario = z.infer<typeof ScenarioSchema>;

export const ScenarioSetSchema = z.array(ScenarioSchema);

export function scenarioId(useCase: UseCase, index: number): string {
  return `${useCase.replaceAll("_", "-")}-${index}`;
}

// The third and sixth scenario of each use case are held out, so every use case has four dev
// and two test scenarios.
export function splitOf(id: string): Split {
  const index = Number(/-(\d+)$/.exec(id)?.[1] ?? "0");
  return index % 3 === 0 ? "test" : "dev";
}

// The first two dev scenarios of each use case, for a fast inner loop. With one per use case,
// the bootstrap interval of a degraded coach's difference still reached zero.
export const QUICK_IDS: readonly string[] = USE_CASES.flatMap((useCase) => [
  scenarioId(useCase, 1),
  scenarioId(useCase, 2),
]);
