import type { PendingDebrief } from "./service";

type DebriefMessageInput = Pick<PendingDebrief, "debrief" | "brief" | "goal" | "minutes">;

function section(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [[title, ...items.map((item) => `- ${item}`)].join("\n")];
}

// The debrief as a plain-text chat message, without the transcript or the lessons.
export function debriefMessage({ debrief, brief, goal, minutes }: DebriefMessageInput): string {
  const name = brief?.person.name ?? "Conversation";
  const heading = `${name}: ${debrief.outcome}, ${Math.max(1, Math.round(minutes))} min`;
  const mine = debrief.commitments.filter((c) => c.owner === "me").map((c) => c.text);
  const theirs = debrief.commitments.filter((c) => c.owner === "them").map((c) => c.text);
  const nextStep = debrief.nextStep.trim();
  const goalLine = goal.trim();
  return [
    [heading, ...(goalLine === "" ? [] : [`Goal: ${goalLine}`])].join("\n"),
    ...(debrief.recap.trim() === "" ? [] : [debrief.recap.trim()]),
    ...section("Went well", debrief.wentWell),
    ...section("Do differently", debrief.improve),
    ...section("Follow-ups", [...(nextStep === "" ? [] : [`Next: ${nextStep}`]), ...mine]),
    ...section("They promised", theirs),
  ].join("\n\n");
}
