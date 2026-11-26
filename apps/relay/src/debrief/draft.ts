import {
  type Brief,
  type Cue,
  DEBRIEF_LIMITS,
  type Debrief,
  type Speaker,
} from "@backchannel/shared";
import type { WearerProfile } from "../ports/research";
import { sentences, tidy } from "../text";

export type DebriefInput = {
  goal: string;
  wearer: WearerProfile | null;
  brief: Brief | null;
  playbook: string[];
  turns: Array<{ speaker: Speaker; text: string }>;
  cues: Cue[];
  minutes: number;
};

export type DebriefDraft = Omit<Debrief, "conversationId">;

// Lessons become playbook lines behind a date and a name, and the brief shows those lines whole.
export const DEBRIEF_TEXT_LIMITS = {
  recap: 200,
  wentWell: 110,
  improve: 110,
  commitment: 90,
  nextStep: 120,
  lesson: 80,
} as const;

const COMMITMENT = /\b(?:I'll|I will|I can send|let me send)\b/i;

export function minutesLabel(minutes: number): string {
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export function commitmentsOf(turns: DebriefInput["turns"]): Debrief["commitments"] {
  const commitments: Debrief["commitments"] = [];
  for (const { speaker, text } of turns) {
    if (speaker === "unknown") continue;
    const sentence = sentences(text.replace(/[\u2018\u2019]/g, "'")).find((candidate) =>
      COMMITMENT.test(candidate),
    );
    if (sentence === undefined) continue;
    commitments.push({ owner: speaker, text: tidy(sentence, DEBRIEF_TEXT_LIMITS.commitment) });
  }
  return commitments.slice(0, DEBRIEF_LIMITS.commitments);
}

export function debriefByRules({ goal, brief, turns, minutes }: DebriefInput): DebriefDraft {
  const commitments = commitmentsOf(turns);
  const person = brief?.person.name ?? "them";
  return {
    outcome: "unclear",
    recap: tidy(
      `Talked with ${person} for ${minutesLabel(minutes)} about ${goal === "" ? "no stated goal" : goal}.`,
      DEBRIEF_TEXT_LIMITS.recap,
    ),
    wentWell: [],
    improve: [],
    commitments,
    nextStep: commitments.find((commitment) => commitment.owner === "me")?.text ?? "",
    lessons: [],
  };
}
