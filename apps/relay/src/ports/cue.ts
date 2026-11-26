import { type Brief, CUE_MAX_CHARS, type Cue, type Speaker } from "@backchannel/shared";
import { tidy } from "../text";
import type { WearerProfile } from "./research";

export type CueTrigger = "them_spoke" | "requested";

export type CueDraft = { kind: Cue["kind"]; text: string };

export type CueInput = {
  goal: string;
  wearer: WearerProfile | null;
  brief: Brief | null;
  turns: Array<{ speaker: Speaker; text: string }>;
  cues: CueDraft[];
  trigger: CueTrigger;
};

export type ParsedCue = { type: "cue"; cue: CueDraft } | { type: "none" };

export const CUE_PROMPT_LIMITS = { profileChars: 1_500, turns: 12, transcriptChars: 1_800 };

const DEFAULT_OPENER = "Introduce yourself and say why you came over.";

export const CUE_SYSTEM = [
  "You are coaching someone through a live face-to-face conversation.",
  "They wear smart glasses and can glance at one short line.",
  "They are pursuing the goal stated in the message.",
  "Give the single most useful line: what they should say or ask next, a fact from the brief worth using now, or a nudge back to the goal.",
  "Use at most 110 characters, in plain ASCII.",
  "Write a SAY cue in the wearer's own first-person voice, ready to speak.",
  "Every claim about the wearer must come from the profile, word for word where numbers and names are concerned.",
  "If the profile does not support an answer, the cue must say so honestly rather than bluff.",
  "Never answer for the wearer about an experience the profile cannot know, such as whether they saw, attended, read, or enjoyed something. Give a STEER or NONE instead.",
  "Never repeat an earlier cue.",
  "Speaker labels can be wrong, so reason from content.",
  "Answer NONE when the wearer is doing fine or nothing new was said.",
  "When the wearer asked for a cue, answer NONE only if nothing at all would help.",
  "Output exactly one line: SAY: <line>, ASK: <question>, FACT: <fact>, STEER: <nudge>, or NONE.",
].join(" ");

const LABELS: Record<Speaker, string> = { me: "Wearer", them: "Them", unknown: "Unknown" };

const TRIGGER_LINES: Record<CueTrigger, string> = {
  them_spoke: "The other person just finished speaking.",
  requested: "The wearer asked for a cue.",
};

function list(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [`${title}:`, ...lines.map((line) => `- ${line}`)];
}

function briefLines(brief: Brief | null): string[] {
  if (brief === null) return ["Brief: (none)"];
  const { person } = brief;
  return [
    `Brief on ${person.name}${person.company === "" ? "" : `, ${person.company}`}:`,
    `Headline: ${person.headline}`,
    ...list(
      "Hooks",
      brief.hooks.map((hook) => `${hook.text} (${hook.source})`),
    ),
    ...list("Angle", brief.angle),
    ...(brief.ask === "" ? [] : [`Ask: ${brief.ask}`]),
    ...list("Avoid", brief.avoid),
    ...list("Lessons", brief.lessons),
  ];
}

// The newest turns that fit both limits, oldest first. The newest turn always fits, cut from
// its start when it alone is too long.
export function recentTranscript(turns: CueInput["turns"]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (const turn of [...turns].reverse()) {
    if (lines.length === CUE_PROMPT_LIMITS.turns) break;
    const line = `${LABELS[turn.speaker]}: ${turn.text}`;
    if (lines.length === 0 && line.length > CUE_PROMPT_LIMITS.transcriptChars) {
      lines.push(line.slice(-CUE_PROMPT_LIMITS.transcriptChars));
      break;
    }
    if (chars + line.length > CUE_PROMPT_LIMITS.transcriptChars) break;
    lines.push(line);
    chars += line.length;
  }
  return lines.reverse();
}

export function cueUserMessage(input: CueInput): string {
  const { wearer } = input;
  const transcript = recentTranscript(input.turns);
  return [
    `Goal: ${input.goal === "" ? "(none stated)" : input.goal}`,
    `Now: ${TRIGGER_LINES[input.trigger]}`,
    "",
    wearer === null ? "Wearer profile: (none)" : `Wearer: ${wearer.name}`,
    ...(wearer === null
      ? []
      : ["Wearer profile:", tidy(wearer.summary, CUE_PROMPT_LIMITS.profileChars)]),
    "",
    ...briefLines(input.brief),
    "",
    "Earlier cues, oldest first:",
    ...(input.cues.length === 0
      ? ["(none)"]
      : input.cues.map((cue) => `- ${cue.kind.toUpperCase()}: ${cue.text}`)),
    "",
    "Transcript, newest last:",
    ...(transcript.length === 0 ? ["(nothing yet)"] : transcript),
  ].join("\n");
}

const ASCII_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\s*[\u2014\u2015]\s*/g, " - "],
  [/[\u2018\u2019\u201a\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, "-"],
  [/\u2026/g, "..."],
  [/\s/g, " "],
];

// The lens font has no glyphs outside printable ASCII.
export function toPrintableAscii(text: string): string {
  let ascii = text;
  for (const [pattern, replacement] of ASCII_REPLACEMENTS) {
    ascii = ascii.replace(pattern, replacement);
  }
  return ascii
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

export function cutCue(text: string, maxChars = CUE_MAX_CHARS): string {
  if (text.length <= maxChars) return text;
  const lastSpace = text.lastIndexOf(" ", maxChars);
  return text.slice(0, lastSpace > 0 ? lastSpace : maxChars).trimEnd();
}

export function cleanCueText(text: string): string {
  return cutCue(toPrintableAscii(text));
}

const CUE_KINDS: ReadonlyArray<Cue["kind"]> = ["say", "ask", "fact", "steer"];
const LABELLED = /^(say|ask|fact|steer)\s*:\s*(.*)$/i;
const NONE = /^none[.!]?$/i;
const WRAPPING_QUOTE = /^(["'`])(.*)\1$/;

function unwrap(text: string): string {
  return text.trim().replace(WRAPPING_QUOTE, "$2").trim();
}

export function parseCueLine(raw: string): ParsedCue | null {
  const line = raw.split(/\r?\n/).find((candidate) => candidate.trim() !== "");
  if (line === undefined) return null;
  const bare = unwrap(toPrintableAscii(line).replace(/^-+\s*/, ""));
  if (NONE.test(bare)) return { type: "none" };
  const labelled = LABELLED.exec(bare);
  if (labelled === null) return null;
  const [, label = "", body = ""] = labelled;
  const kind = CUE_KINDS.find((candidate) => candidate === label.toLowerCase());
  const text = cutCue(unwrap(body));
  if (kind === undefined || text === "") return null;
  return { type: "cue", cue: { kind, text } };
}

const ANGLE_PREFIX = /^(?:you|me|say|angle)\s*:\s*/i;

function said(cues: readonly CueDraft[], text: string): boolean {
  const wanted = text.toLowerCase();
  return cues.some((cue) => cue.text.toLowerCase() === wanted);
}

function draft(kind: Cue["kind"], text: string): CueDraft | null {
  const clean = cleanCueText(text);
  return clean === "" ? null : { kind, text: clean };
}

export function cueByRules(input: CueInput): CueDraft | null {
  const { brief, turns, trigger, goal } = input;
  const lastThem = [...turns].reverse().find((turn) => turn.speaker === "them");
  if (trigger === "requested" && lastThem === undefined) {
    return draft("say", brief?.opener ?? DEFAULT_OPENER);
  }
  // A question gets the first angle line not cued yet, then the ask, since repeats are dropped.
  if (lastThem?.text.trim().endsWith("?")) {
    const answer = [
      ...(brief?.angle ?? []).map((line) => line.replace(ANGLE_PREFIX, "")),
      brief?.ask ?? "",
    ]
      .filter((line) => line !== "")
      .find((line) => !said(input.cues, cleanCueText(line)));
    if (answer !== undefined) return draft("say", answer);
  }
  if (trigger === "them_spoke") return null;
  if (brief !== null && brief.ask !== "" && !said(input.cues, cleanCueText(brief.ask))) {
    return draft("ask", brief.ask);
  }
  return goal === "" ? null : draft("steer", `Bring it back to: ${goal}`);
}
