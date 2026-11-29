import { z } from "zod";
import { LENS_LINE_CHARS, type LensSlot } from "./lens";
import { IsoDateTimeSchema } from "./time";

const Text = z.string().trim().min(1);
const MaybeEmptyText = z.string().trim();

export const BRIEF_LIMITS = {
  hooks: 4,
  beliefs: 2,
  history: 3,
  angle: 3,
  avoid: 2,
  lessons: 2,
  sources: 8,
  // A bank of memory cues the decision model picks from during the conversation, so most turns
  // that need a line get one without a call to the cue model. Choosing among 12 and 16 options
  // took the decision model as long as among 4 (median 330 ms on Nov 27), and 12 holds three of
  // each kind of moment the bank covers.
  ifAsked: 12,
} as const;

// Where the lens puts each line of a brief. The relay holds every line it writes to its slot, so
// the lens shows it whole: three items of two lines fill the angle page under its title, and an
// opener of three lines and an ask of two fill the say page under theirs.
const ITEM = { mark: "- ", lines: 2 } as const;
export const BRIEF_SLOTS = {
  headline: { mark: "", lines: 2 },
  companyLine: { mark: "", lines: 2 },
  goal: { mark: "Goal: ", lines: 2 },
  belief: ITEM,
  hook: ITEM,
  history: { mark: "Before: ", lines: 2 },
  angle: ITEM,
  opener: { mark: "", lines: 3 },
  ask: { mark: "", lines: 2 },
  avoid: ITEM,
  lesson: ITEM,
} as const satisfies Record<string, LensSlot>;

// The lens shows "Q: " and the question on one line, and the answer on two lines, so neither is
// ever cut.
export const IF_ASKED_LIMITS = {
  question: LENS_LINE_CHARS - "Q: ".length,
  answer: 110,
  answerLines: 2,
} as const;

// The wire limit for any cue, prepared answers and stored cues included.
export const CUE_MAX_CHARS = 140;

// A live cue is a memory cue the wearer takes in at a glance and says in their own words, such
// as "Cite 40ms p95 proof". The model is asked for MEMORY_CUE_WORDS; a longer line is cut down
// to fit MEMORY_CUE_MAX_WORDS and MEMORY_CUE_MAX_CHARS.
export const MEMORY_CUE_WORDS = { min: 3, max: 5 } as const;
export const MEMORY_CUE_MAX_WORDS = 6;
export const MEMORY_CUE_MAX_CHARS = 48;

export const DEBRIEF_LIMITS = {
  wentWell: 3,
  improve: 3,
  commitments: 5,
  lessons: 2,
} as const;

export const RECENT_CONVERSATIONS_MAX = 5;

export const CoverageSchema = z.enum(["rich", "partial", "thin"]);
export type Coverage = z.infer<typeof CoverageSchema>;

// A question the other person is likely to ask, and the line the wearer can say back.
export const IfAskedSchema = z.object({
  question: Text.max(IF_ASKED_LIMITS.question),
  answer: Text.max(IF_ASKED_LIMITS.answer),
});
export type IfAsked = z.infer<typeof IfAskedSchema>;

export const BriefSchema = z.object({
  id: Text,
  person: z.object({
    name: Text,
    company: MaybeEmptyText,
    role: Text.optional(),
    headline: Text,
    // What the company does. Absent in a brief stored before the field existed, and when no
    // finding says.
    companyLine: Text.optional(),
  }),
  goal: MaybeEmptyText,
  hooks: z.array(z.object({ text: Text, source: Text })).max(BRIEF_LIMITS.hooks),
  // Views the person holds to. Absent in a brief stored before the field existed.
  beliefs: z.array(Text).max(BRIEF_LIMITS.beliefs).optional(),
  history: z.array(Text).max(BRIEF_LIMITS.history),
  angle: z.array(Text).max(BRIEF_LIMITS.angle),
  opener: Text,
  ask: MaybeEmptyText,
  avoid: z.array(Text).max(BRIEF_LIMITS.avoid),
  lessons: z.array(Text).max(BRIEF_LIMITS.lessons),
  sources: z
    .array(z.object({ title: Text, url: z.url({ protocol: /^https?$/ }) }))
    .max(BRIEF_LIMITS.sources),
  coverage: CoverageSchema,
  createdAt: IsoDateTimeSchema,
  // Parsing gives a brief stored before prepared answers existed an empty list. The type keeps
  // the field optional so briefs built in code before it existed still compile.
  ifAsked: z.array(IfAskedSchema).max(BRIEF_LIMITS.ifAsked).default([]).optional(),
});
export type Brief = z.infer<typeof BriefSchema>;

export const ResearchStepSchema = z.enum([
  "profile",
  "playbook",
  "people",
  "posts",
  "web",
  "x",
  "writing",
]);
export type ResearchStep = z.infer<typeof ResearchStepSchema>;

export const ResearchStatusSchema = z.enum(["started", "done", "skipped", "failed"]);
export type ResearchStatus = z.infer<typeof ResearchStatusSchema>;

export const CueSchema = z.object({
  id: Text,
  kind: z.enum(["say", "ask", "fact", "steer"]),
  text: Text.max(CUE_MAX_CHARS),
  // True when the cue recovers a conversation that is going wrong.
  risk: z.boolean().optional(),
});
export type Cue = z.infer<typeof CueSchema>;

export const SpeakerSchema = z.enum(["me", "them", "unknown"]);
export type Speaker = z.infer<typeof SpeakerSchema>;

export const OutcomeSchema = z.enum(["achieved", "progress", "missed", "unclear"]);
export type Outcome = z.infer<typeof OutcomeSchema>;

export const DebriefSchema = z.object({
  conversationId: Text,
  outcome: OutcomeSchema,
  recap: Text,
  wentWell: z.array(Text).max(DEBRIEF_LIMITS.wentWell),
  improve: z.array(Text).max(DEBRIEF_LIMITS.improve),
  commitments: z
    .array(z.object({ owner: z.enum(["me", "them"]), text: Text }))
    .max(DEBRIEF_LIMITS.commitments),
  nextStep: MaybeEmptyText,
  lessons: z.array(Text).max(DEBRIEF_LIMITS.lessons),
});
export type Debrief = z.infer<typeof DebriefSchema>;

export const ConversationSummarySchema = z.object({
  conversationId: Text,
  personName: Text,
  company: MaybeEmptyText,
  goal: MaybeEmptyText,
  outcome: OutcomeSchema,
  atIso: IsoDateTimeSchema,
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;
