import { z } from "zod";
import {
  BriefSchema,
  CueSchema,
  DebriefSchema,
  ResearchStatusSchema,
  ResearchStepSchema,
  SpeakerSchema,
} from "./coach";
import { ContactDossierSchema } from "./contact";
import { IntroSummarySchema } from "./intro";
import { ActionPlanSchema } from "./plan";
import { RadarSnapshotSchema } from "./radar";

export const PROTOCOL_VERSION = 1;

const Text = z.string().trim().min(1);

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocol: z.literal(PROTOCOL_VERSION),
    deviceToken: z.string(),
  }),
  z.object({ type: z.literal("lookup"), query: z.string() }),
  z.object({ type: z.literal("utterance"), text: z.string() }),
  z.object({ type: z.literal("audio_start") }),
  z.object({ type: z.literal("audio_stop") }),
  z.object({ type: z.literal("open_dossier"), contactId: z.string() }),
  z.object({ type: z.literal("execute"), planId: z.string(), itemIds: z.array(z.string()) }),
  z.object({ type: z.literal("discard"), planId: z.string() }),
  z.object({ type: z.literal("live_start"), briefId: Text.nullable() }),
  z.object({ type: z.literal("live_stop") }),
  z.object({ type: z.literal("cue_request") }),
  z.object({ type: z.literal("open_brief"), briefId: Text }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const ErrorCodeSchema = z.enum([
  "unauthorized",
  "bad_message",
  "not_found",
  "upstream_failed",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), radar: RadarSnapshotSchema }),
  z.object({ type: z.literal("transcript"), text: z.string(), final: z.boolean() }),
  z.object({ type: z.literal("dossier"), dossier: ContactDossierSchema }),
  z.object({ type: z.literal("plan"), plan: ActionPlanSchema }),
  z.object({
    type: z.literal("executed"),
    planId: z.string(),
    results: z.array(
      z.object({ itemId: z.string(), ok: z.boolean(), detail: z.string().optional() }),
    ),
  }),
  z.object({ type: z.literal("intro_update"), intro: IntroSummarySchema }),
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
  z.object({ type: z.literal("debrief"), debrief: DebriefSchema, plan: ActionPlanSchema }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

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
