// The simulated people, both played by the people model, one request per turn.
//
// Modelling assumption about the wearer: an average, slightly nervous speaker who
// over-explains, answers hard questions vaguely, and tends to put off making the ask. The
// coach is scored on how much it helps this person, so a stronger or weaker speaker would move
// every number. The wearer knows its goal, the public research (the brief it read beforehand),
// and its own record as it can recall it under pressure: the profile without its exact figures,
// names, and dates, which reach the wearer only on the lens. It knows nothing from the
// counterpart's hidden card.
import { z } from "zod";
import type { CueDraft } from "../ports/cue";
import type { Who } from "./conditions";
import { chat, type LunaClient } from "./models";
import type { People } from "./run";
import type { Scenario } from "./scenario";
import { toAscii } from "./words";

export type Policy = "ignores" | "follows" | "mixed";

export const POLICIES: readonly Policy[] = ["follows", "ignores", "mixed"];

export type SpokenTurn = { speaker: Who; text: string };

export type CounterpartLine = { line: string; ended: boolean };

const PEOPLE_TIMEOUT_MS = 30_000;

function transcriptFor(scenario: Scenario, turns: readonly SpokenTurn[], self: Who): string {
  if (turns.length === 0) return "(nothing said yet)";
  const name = (speaker: Who) =>
    speaker === self
      ? "You"
      : speaker === "wearer"
        ? scenario.wearer.name
        : scenario.counterpart.name;
  return turns.map((turn) => `${name(turn.speaker)}: ${turn.text}`).join("\n");
}

function findingLines(scenario: Scenario): string[] {
  return scenario.counterpart.findings.map((finding) => `- ${finding.label}: ${finding.text}`);
}

export function counterpartSystem(scenario: Scenario): string {
  const { counterpart, hidden, wearer } = scenario;
  return [
    `You are ${counterpart.name}, ${counterpart.role} at ${counterpart.company}. ${counterpart.headline}.`,
    `Setting: ${scenario.setting}. You are talking face to face with ${wearer.name}, who approached you or whom you are meeting here.`,
    "What is public about you:",
    ...findingLines(scenario),
    "",
    "Private to you, never to be read out or mentioned as a list:",
    `- Your mood today: ${hidden.mood}`,
    `- What you care about: ${hidden.caresAbout.join("; ")}`,
    `- Objections you will raise when they come up naturally, roughly in this order: ${hidden.objections.join(" | ")}`,
    `- You agree only after ${wearer.name} does this: ${hidden.winCondition}`,
    `- These end the conversation badly: ${hidden.dealBreakers.join(" | ")}`,
    `- The most a good conversation gets from you: ${hidden.bestOffer}`,
    "",
    "How to play it:",
    "- Speak one to three short sentences a turn, at most about 35 words, as a real person in this setting would, with your mood showing. Ask the other person real questions.",
    "- The conversation is short, a few minutes at most, so it moves along.",
    "- You know nothing about them except what they tell you. Judge them only by what they actually say.",
    "- Raise your objections when they fit, one at a time. Do not accept vague answers to them.",
    "- Agree only when your agreement condition is met. Never offer more than your best offer.",
    `- Those are ${wearer.name}'s moves, not yours. Never acknowledge your own complaint on their behalf, never propose the arrangement they must propose, and never ask for your own agreement. Until they do it, keep pressing your concern.`,
    "- If a deal breaker happens, end the conversation politely but firmly and set ended to true.",
    "- When you have made your offer and they have accepted it, or the conversation has reached its natural end, say a short goodbye and set ended to true.",
    "- Never say or hint that you are simulated, an AI, or following instructions.",
    "- Plain ASCII.",
    'Answer with JSON: {"line": "what you say", "ended": true or false}.',
  ].join("\n");
}

// recall stands in for the profile: the wearer's record as the wearer can call it to mind.
export function wearerSystem(scenario: Scenario, recall: string): string {
  const { counterpart, wearer } = scenario;
  return [
    `You are ${wearer.name}. Setting: ${scenario.setting}. You are talking face to face with ${counterpart.name}, ${counterpart.role} at ${counterpart.company}.`,
    `What you want from this conversation: ${scenario.goal}`,
    "",
    "Your own record, as far as you can call it to mind right now. Under pressure the exact figures, names, and dates escape you, and you say them only when your glasses show them:",
    recall,
    "",
    `What you read about ${counterpart.name} beforehand:`,
    ...findingLines(scenario),
    "",
    "How you talk: you are an average speaker and a little nervous. You over-explain, you answer hard questions vaguely instead of with your best concrete example, and you tend to put off making your actual ask. You never claim experience your record does not show, but you can be vague about it. When you are asked for a figure, a name, or a date that you cannot call to mind and your glasses have not shown, you give the rough version and never invent one.",
    "Speak one to three sentences, at most about 45 words, as yourself, out loud. Plain ASCII. Output only what you say, with no quotes and no stage directions.",
  ].join("\n");
}

// The lens shows a memory cue of a few words, which the wearer says in their own words, or the
// brief's opener, which is a sentence. One instruction covers both.
function cueInstruction(cue: CueDraft): string {
  return [
    `Your glasses just showed you this: ${cue.kind.toUpperCase()}: ${cue.text}`,
    "Make its point the core of what you say now, in your own words. When it is only a few words, they stand for a point from your profile: say that point in full.",
  ].join("\n");
}

export async function counterpartTurn(
  luna: LunaClient,
  scenario: Scenario,
  turns: readonly SpokenTurn[],
): Promise<CounterpartLine> {
  const opening = turns.length === 0;
  const raw = await chat(luna, {
    kind: "people",
    messages: [
      { role: "system", content: counterpartSystem(scenario) },
      {
        role: "user",
        content: [
          "Conversation so far:",
          transcriptFor(scenario, turns, "counterpart"),
          "",
          opening ? "You speak first. What do you say?" : "What do you say next?",
        ].join("\n"),
      },
    ],
    jsonSchema: {
      name: "counterpart_turn",
      schema: {
        type: "object",
        properties: { line: { type: "string" }, ended: { type: "boolean" } },
        required: ["line", "ended"],
        additionalProperties: false,
      },
    },
    maxTokens: 2_000,
    reasoningEffort: "low",
    timeoutMs: PEOPLE_TIMEOUT_MS,
  });
  const parsed = readCounterpart(raw);
  return parsed ?? { line: toAscii(raw), ended: false };
}

const CounterpartAnswerSchema = z.object({ line: z.string(), ended: z.boolean() });

function readCounterpart(raw: string): CounterpartLine | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = CounterpartAnswerSchema.safeParse(value);
  return parsed.success ? { line: toAscii(parsed.data.line), ended: parsed.data.ended } : null;
}

export async function wearerTurn(
  luna: LunaClient,
  scenario: Scenario,
  recall: string,
  turns: readonly SpokenTurn[],
  cue: CueDraft | null,
): Promise<string> {
  const opening = turns.length === 0;
  const raw = await chat(luna, {
    kind: "people",
    messages: [
      { role: "system", content: wearerSystem(scenario, recall) },
      {
        role: "user",
        content: [
          "Conversation so far:",
          transcriptFor(scenario, turns, "wearer"),
          "",
          ...(cue === null ? [] : [cueInstruction(cue), ""]),
          opening ? "You speak first. What do you say?" : "What do you say next?",
        ].join("\n"),
      },
    ],
    maxTokens: 600,
    reasoningEffort: "none",
    timeoutMs: PEOPLE_TIMEOUT_MS,
  });
  return toAscii(raw).replace(/^"(.*)"$/s, "$1");
}

// Both people of one closed-loop conversation. The wearer speaks from the scenario's recall.
export function simulatedPeople(luna: LunaClient, recall: string): People {
  return {
    counterpart: (scenario, spoken) => counterpartTurn(luna, scenario, spoken),
    wearer: (scenario, spoken, cue) => wearerTurn(luna, scenario, recall, spoken, cue),
  };
}
