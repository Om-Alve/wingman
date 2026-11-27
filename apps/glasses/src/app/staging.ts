import {
  identityLine,
  type RadarSnapshot,
  ResearchStepSchema,
  type ServerMessage,
  type StagedBrief,
} from "@backchannel/shared";
import { type ResearchEntry, withStep } from "./state";

// What the phone shows for each sentence the wearer typed, newest first.
export type StagingStatus =
  | { kind: "sent" }
  | { kind: "researching"; steps: ResearchEntry[] }
  | { kind: "ready"; staged: StagedBrief }
  | { kind: "failed"; message: string };
export type Staging = { stageId: string; text: string; status: StagingStatus };

export type StageMessage = Extract<
  ServerMessage,
  { type: "stage_progress" | "brief_staged" | "stage_failed" }
>;

export const STAGING_KEPT = 5;
const STEP_COUNT = ResearchStepSchema.options.length;

export const LOST_LINK =
  "Connection lost. If research finishes, the brief shows under Ready briefs.";

export function addStaging(list: readonly Staging[], entry: Staging): Staging[] {
  return [entry, ...list.filter((seen) => seen.stageId !== entry.stageId)].slice(0, STAGING_KEPT);
}

function nextStatus(status: StagingStatus, message: StageMessage): StagingStatus {
  switch (message.type) {
    case "stage_progress": {
      if (status.kind === "ready" || status.kind === "failed") return status;
      const { step, status: stepStatus, detail } = message;
      const steps = status.kind === "researching" ? status.steps : [];
      return { kind: "researching", steps: withStep(steps, { step, status: stepStatus, detail }) };
    }
    case "brief_staged":
      return { kind: "ready", staged: message.staged };
    case "stage_failed":
      return { kind: "failed", message: message.message };
  }
}

// A message for a sentence the phone no longer lists is dropped.
export function onStageMessage(list: readonly Staging[], message: StageMessage): Staging[] {
  return list.map((entry) =>
    entry.stageId === message.stageId
      ? { ...entry, status: nextStatus(entry.status, message) }
      : entry,
  );
}

// The relay still finishes a run whose connection dropped, but this phone will not hear of it.
export function loseInFlight(list: readonly Staging[]): Staging[] {
  return list.map((entry) =>
    entry.status.kind === "sent" || entry.status.kind === "researching"
      ? { ...entry, status: { kind: "failed", message: LOST_LINK } }
      : entry,
  );
}

export type Tone = "busy" | "ready" | "failed";
export type StagingRow = { text: string; status: string; tone: Tone };
export type ReadyRow = { briefId: string; identity: string; goal: string };

function settledSteps(steps: readonly ResearchEntry[]): number {
  return steps.filter((entry) => entry.status !== "started").length;
}

export function stagingRow({ text, status }: Staging): StagingRow {
  switch (status.kind) {
    case "sent":
      return { text, status: "Reading your sentence...", tone: "busy" };
    case "researching": {
      const latest = [...status.steps].reverse().find((entry) => entry.status !== "started");
      const detail = latest === undefined || latest.detail === "" ? "Starting" : latest.detail;
      return {
        text,
        status: `Researching ${settledSteps(status.steps)}/${STEP_COUNT}: ${detail}`,
        tone: "busy",
      };
    }
    case "ready":
      return { text, status: `Ready: ${identityLine(status.staged)}`, tone: "ready" };
    case "failed":
      return { text, status: `Failed: ${status.message}`, tone: "failed" };
  }
}

export function readyRows({ staged }: RadarSnapshot): ReadyRow[] {
  return staged.map((brief) => ({
    briefId: brief.briefId,
    identity: identityLine(brief),
    goal: brief.goal === "" ? "No goal given" : `Goal: ${brief.goal}`,
  }));
}
