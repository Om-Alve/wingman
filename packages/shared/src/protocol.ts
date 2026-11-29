import { z } from "zod";
import {
  BriefSchema,
  CueSchema,
  DebriefSchema,
  ResearchStatusSchema,
  ResearchStepSchema,
  SpeakerSchema,
} from "./coach";
import { ActionPlanSchema } from "./plan";
import { RadarSnapshotSchema, StagedBriefSchema } from "./radar";

export const PROTOCOL_VERSION = 1;

const Text = z.string().trim().min(1);

// A typed sentence naming one person, their company, and the goal.
export const STAGE_TEXT_MAX = 300;

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocol: z.literal(PROTOCOL_VERSION),
    deviceToken: z.string(),
  }),
  z.object({ type: z.literal("utterance"), text: z.string() }),
  z.object({ type: z.literal("audio_start") }),
  z.object({ type: z.literal("audio_stop") }),
  // The wearer cancelled the recording, so the relay drops it without transcribing it.
  z.object({ type: z.literal("audio_cancel") }),
  z.object({ type: z.literal("execute"), planId: z.string(), itemIds: z.array(z.string()) }),
  z.object({ type: z.literal("discard"), planId: z.string() }),
  // roleTagged: every live audio frame starts with one speaker role byte. Absent means raw PCM.
  z.object({
    type: z.literal("live_start"),
    briefId: Text.nullable(),
    roleTagged: z.boolean().optional(),
  }),
  z.object({ type: z.literal("live_stop") }),
  z.object({ type: z.literal("open_brief"), briefId: Text }),
  // Research a brief in the background, without taking over the lens. The client picks the
  // stageId, and every message about the run carries it.
  z.object({
    type: z.literal("stage_brief"),
    stageId: Text,
    text: Text.max(STAGE_TEXT_MAX),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const ErrorCodeSchema = z.enum([
  "unauthorized",
  "bad_message",
  "not_found",
  "upstream_failed",
  // The wearer, or the relay as a whole, has used the day's allowance of what was asked for.
  "limit_reached",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), radar: RadarSnapshotSchema }),
  z.object({ type: z.literal("transcript"), text: z.string(), final: z.boolean() }),
  z.object({
    type: z.literal("executed"),
    planId: z.string(),
    results: z.array(
      z.object({ itemId: z.string(), ok: z.boolean(), detail: z.string().optional() }),
    ),
  }),
  z.object({ type: z.literal("error"), code: ErrorCodeSchema, message: z.string() }),
  z.object({
    type: z.literal("research_progress"),
    step: ResearchStepSchema,
    status: ResearchStatusSchema,
    detail: z.string().trim(),
  }),
  z.object({ type: z.literal("brief"), brief: BriefSchema }),
  z.object({
    type: z.literal("live_state"),
    state: z.enum(["listening", "ended"]),
    conversationId: Text,
  }),
  z.object({ type: z.literal("heard"), speaker: SpeakerSchema, text: Text, final: z.boolean() }),
  z.object({ type: z.literal("cue"), cue: CueSchema }),
  // A finished turn of the other person gets no cue.
  z.object({ type: z.literal("no_cue") }),
  z.object({ type: z.literal("debrief"), debrief: DebriefSchema, plan: ActionPlanSchema }),
  z.object({
    type: z.literal("stage_progress"),
    stageId: Text,
    step: ResearchStepSchema,
    status: ResearchStatusSchema,
    detail: z.string().trim(),
  }),
  // The brief is stored, and a snapshot listing it follows.
  z.object({ type: z.literal("brief_staged"), stageId: Text, staged: StagedBriefSchema }),
  z.object({ type: z.literal("stage_failed"), stageId: Text, message: Text }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// The Even app's guess at who is speaking in each audio frame. It is not an identity check.
export type SpeakerRole = "unknown" | "self" | "other";

// A role-tagged live frame is this byte, the index of its role, followed by the PCM.
export const SPEAKER_ROLE_BYTES: readonly SpeakerRole[] = ["unknown", "self", "other"];

export function speakerRoleOf(value: unknown): SpeakerRole {
  return value === "self" || value === "other" ? value : "unknown";
}

export function tagFrame(role: SpeakerRole, pcm: Uint8Array): Uint8Array {
  const frame = new Uint8Array(pcm.byteLength + 1);
  frame[0] = SPEAKER_ROLE_BYTES.indexOf(role);
  frame.set(pcm, 1);
  return frame;
}

// An unknown role byte reads as unknown, so a newer sender cannot break an older relay.
export function untagFrame(frame: Uint8Array): { role: SpeakerRole; pcm: Uint8Array } {
  return {
    role: SPEAKER_ROLE_BYTES[frame[0] ?? 0] ?? "unknown",
    pcm: frame.subarray(1),
  };
}

export type ParseResult<T> = { ok: true; message: T } | { ok: false; error: string };

function parseWith<T>(schema: z.ZodType<T>, raw: string): ParseResult<T> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : raw}` };
  }
  const result = schema.safeParse(json);
  if (!result.success) return { ok: false, error: z.prettifyError(result.error) };
  return { ok: true, message: result.data };
}

export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
  return parseWith(ClientMessageSchema, raw);
}

export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
  return parseWith(ServerMessageSchema, raw);
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}
