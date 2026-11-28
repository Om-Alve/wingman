import {
  type Brief,
  CUE_MAX_CHARS,
  type Cue,
  MEMORY_CUE_MAX_CHARS,
  MEMORY_CUE_MAX_WORDS,
  MEMORY_CUE_WORDS,
  type Speaker,
} from "@backchannel/shared";
import { contentWords } from "../live/words";
import { tidy } from "../text";
import type { TurnKind } from "./decider";
import type { WearerProfile } from "./research";

export type CueTrigger = "them_spoke" | "requested";

// risk marks a line that recovers a conversation gone wrong. The decider sets it, never the
// cue model.
export type CueDraft = { kind: Cue["kind"]; text: string; risk?: true };

// voice is the recogniser's voice id for the turn. Speaker stays unknown until the turn is
// attributed, and the newest turn is the one the model is asked about.
export type CueTurn = { speaker: Speaker; text: string; voice: number | null };

export type CueInput = {
  goal: string;
  wearer: WearerProfile | null;
  brief: Brief | null;
  turns: CueTurn[];
  cues: CueDraft[];
  // Lines a cue just repeated, so the retry must not say them again.
  avoid: string[];
  // Set under the avoid experiment, when avoid also lists the wearer's last two lines and every
  // cue shown, on a first try as well as a retry.
  avoidAll?: true;
  // Who the newest line's voice id has belonged to on recent lines, when it has been
  // consistent; null when it has not, or is new.
  voiceSays: "me" | "them" | null;
  trigger: CueTrigger;
  // Set when the decider found that the other person said the newest line and what kind of
  // line it is. The model then writes the line only.
  kind?: TurnKind;
  // Set when they are closing and the wearer has not made the ask, so the line makes it.
  askNow?: true;
  // Set when the line is written while the decider still decides the newest turn, under the
  // speculate experiment. The model only writes the line, as with a kind, without knowing it.
  speculative?: true;
  // Set under the opener experiment when the other person's first or second turn opens or asks,
  // so the line holds the ask back.
  early?: true;
};

// The model's reading of who spoke the newest turn.
export type Who = "me" | "them" | "unsure";

export type CueAnswer = { who: Who; cue: CueDraft | null };

export type ParsedCue = { type: "cue"; cue: CueDraft } | { type: "none" };

export const CUE_PROMPT_LIMITS = {
  profileChars: 1_500,
  turns: 12,
  transcriptChars: 1_800,
  wearerLines: 10,
  wearerLineChars: 200,
};

const DEFAULT_OPENER = "Intro yourself, why you came";

const CUE_LENGTH = `${MEMORY_CUE_WORDS.min} to ${MEMORY_CUE_WORDS.max} words`;

const CUE_INTRO = [
  "You are coaching someone through a live face-to-face conversation.",
  `They wear smart glasses and glance at a memory cue of ${CUE_LENGTH} while keeping eye contact, then say the point in their own words.`,
  "The wearer is the person in the profile, pursuing the goal stated in the message. The other person is the one the brief describes.",
];

const CUE_RULES = [
  "Give the single most useful cue: a point or proof to make, a question to ask, a fact from the brief worth using now, or a nudge back to the goal.",
  "Prefer a cue that responds to what the other person just said, a follow-up question about it or a link between it and the wearer's profile, over restating who the wearer is.",
  "When the other person asks the wearer a question, the cue is a SAY naming the point from the profile that answers it, one the wearer has not made yet. Never turn their question back on them.",
  `Write ${CUE_LENGTH}, never more than ${MEMORY_CUE_MAX_WORDS}, in plain ASCII. Write a telegraphic memory trigger, not a sentence to read aloud: drop articles, pronouns, and filler, and keep the key name, number, or noun.`,
  "A SAY names the point or proof to make, led by a verb, such as Cite 40ms p95 proof, Mention Stripe migration win, or Admit gap, pivot to Python.",
  "An ASK names the question's topic, such as Ask their Q3 bottleneck or Ask about team roadmap.",
  "A FACT is one fact from the brief, such as Ex-Stripe, led payments or Posted on Rust rewrite.",
  "A STEER is a short tactical nudge, such as Make the internship ask or Slow down, answer directly.",
  "Every claim about the wearer must come from the profile, word for word where numbers and names are concerned. Never invent a fact, number, tool, or experience for the wearer.",
  "If the profile does not support an answer, the cue must say so honestly rather than bluff, such as Admit gap, offer to learn.",
  "Never answer for the wearer about an experience the profile cannot know, such as whether they saw, attended, read, or enjoyed something. Give a STEER or NONE instead.",
  "Never suggest something the wearer has already said or asked, and never repeat an earlier cue, even in new words.",
  "The brief's opener and ask are fair to suggest until the wearer has said them.",
  "Once the ask has been made, do not suggest it again unless the other person avoided it, and then say so in a STEER.",
];

const CUE_LINE = "SAY: <point>, ASK: <topic>, FACT: <fact>, STEER: <nudge>, or NONE.";

export const CUE_SYSTEM = [
  ...CUE_INTRO,
  "Answer in exactly two lines.",
  "Line 1 says who spoke the newest transcript line: WHO: ME for the wearer, WHO: THEM for the other person, or WHO: UNSURE.",
  "Speech recognition often mishears words and often cannot tell the two voices apart, so transcript labels can be wrong. Decide from content.",
  "A line that states the wearer's background, makes the wearer's ask, asks the other person to repeat or explain something, answers a question the other person asked the wearer, repeats a line the lens showed, works the key words of a cue the lens showed into a sentence, or repeats something the wearer said before, even with a few words changed, is the wearer's.",
  "A line that explains the other person's own work, or asks the wearer about themselves, is the other person's.",
  "Speakers usually take turns, so a short reply such as Right or Sure just after the other person spoke is usually the wearer's.",
  "A voice note, when given, says whose lines the recogniser's voice for the newest line has carried lately. It is usually right but can be wrong.",
  `Line 2 is the cue: ${CUE_LINE}`,
  ...CUE_RULES,
  "Unless the wearer asked for a cue, answer NONE when the newest line is the wearer's, when the wearer is doing fine, or when nothing new was said.",
  "When the wearer asked for a cue, answer NONE only if nothing at all would help.",
].join(" ");

const OPENING_ASK_RULE =
  "When they give the wearer an opening, the cue makes the ask, in words the wearer has not used yet.";

const CUE_WRITE_LINES = [
  ...CUE_INTRO,
  "The other person said the newest transcript line, and the message says what kind of line it is.",
  `Answer in one line: ${CUE_LINE}`,
  ...CUE_RULES,
  "When they raise an objection, the cue is a SAY naming the evidence from the profile that answers it, or an honest concession, such as Concede, ask their metric.",
  OPENING_ASK_RULE,
  "Answer NONE only if nothing at all would help.",
];

// Who spoke is already decided, and the wearer needs a line, so the model only writes it.
export const CUE_WRITE_SYSTEM = CUE_WRITE_LINES.join(" ");

// The same, early in the conversation under the opener experiment, where the ask waits.
export const CUE_EARLY_SYSTEM = CUE_WRITE_LINES.filter((line) => line !== OPENING_ASK_RULE).join(
  " ",
);

const VOICE_NOTES: Record<"me" | "them", string> = {
  me: "the wearer's recent lines",
  them: "the other person's recent lines",
};

const LABELS: Record<Speaker, string> = { me: "Wearer", them: "Them", unknown: "Unknown" };

const TRIGGER_LINES: Record<CueTrigger, string> = {
  them_spoke: "Someone just finished speaking.",
  requested: "The wearer tapped for a cue. The newest line may be either person's.",
};

const KIND_LINES: Record<TurnKind, string> = {
  question:
    "The other person just asked the wearer a question. Write a SAY naming the point that answers it.",
  objection:
    "The other person just raised an objection. Write a SAY naming the point that answers it.",
  opening: "The other person just gave the wearer an opening for the ask. Write a cue for the ask.",
  statement: "The other person just said something the wearer should respond to.",
  closing: "The other person is wrapping up. Help the wearer secure the next step.",
};

const SPECULATIVE_LINE =
  "The other person just finished speaking. Write the line the wearer needs now.";

const EARLY_LINE =
  "Early in the conversation, the other person just invited the wearer to talk. Do not make the ask yet. If they named a problem or time pressure, write a SAY that cues acknowledging it first. Otherwise write a SAY that cues the brief's opener or the reason for coming over.";

const ASK_NOW_LINE =
  "The other person is wrapping up, and the wearer has not made the ask yet. Write one SAY that cues the ask now, in words the wearer has not used.";

function nowLine(input: CueInput): string {
  if (input.askNow === true) return ASK_NOW_LINE;
  if (input.early === true) return EARLY_LINE;
  if (input.kind !== undefined) return KIND_LINES[input.kind];
  return input.speculative === true ? SPECULATIVE_LINE : TRIGGER_LINES[input.trigger];
}

export function cueSystem(input: CueInput): string {
  if (input.early === true) return CUE_EARLY_SYSTEM;
  return input.kind === undefined && input.speculative !== true ? CUE_SYSTEM : CUE_WRITE_SYSTEM;
}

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

// Everything the lens has shown the wearer: the brief's opener and ask, then every cue.
function shownLines(input: CueInput): string[] {
  const { brief } = input;
  return [
    ...(brief === null ? [] : [`OPENER: ${brief.opener}`]),
    ...(brief === null || brief.ask === "" ? [] : [`THE ASK: ${brief.ask}`]),
    ...input.cues.map((cue) => `${cue.kind.toUpperCase()}: ${cue.text}`),
  ];
}

function wearerLines(turns: readonly CueTurn[]): string[] {
  return turns
    .filter((turn) => turn.speaker === "me")
    .slice(-CUE_PROMPT_LIMITS.wearerLines)
    .map((turn) => tidy(turn.text, CUE_PROMPT_LIMITS.wearerLineChars));
}

function avoidTitle(input: CueInput): string {
  return input.avoidAll === true
    ? "Do not repeat any of these, even in new words"
    : "Your last cue repeated these. Suggest something else";
}

const labelled = (title: string, lines: readonly string[]) => [
  `${title}:`,
  ...(lines.length === 0 ? ["(none)"] : lines.map((line) => `- ${line}`)),
];

// What stays the same through a conversation comes first and what changes every turn last, so
// hosts that cache a prompt's prefix reuse the goal, profile, and brief.
export function cueUserMessage(input: CueInput): string {
  const { wearer } = input;
  const transcript = recentTranscript(input.turns);
  return [
    `Goal: ${input.goal === "" ? "(none stated)" : input.goal}`,
    "",
    wearer === null ? "Wearer profile: (none)" : `Wearer: ${wearer.name}`,
    ...(wearer === null
      ? []
      : ["Wearer profile:", tidy(wearer.summary, CUE_PROMPT_LIMITS.profileChars)]),
    "",
    ...briefLines(input.brief),
    "",
    ...labelled("Lines the lens has shown the wearer, oldest first", shownLines(input)),
    "",
    ...labelled("Things the wearer has already said, oldest first", wearerLines(input.turns)),
    "",
    ...(input.avoid.length === 0 ? [] : [...labelled(avoidTitle(input), input.avoid), ""]),
    `Now: ${nowLine(input)}`,
    "",
    "Transcript, newest last:",
    ...(transcript.length === 0 ? ["(nothing yet)"] : transcript),
    ...(input.voiceSays === null
      ? []
      : ["", `Voice note: the newest line's voice has carried ${VOICE_NOTES[input.voiceSays]}.`]),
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

// Words a memory cue does without. Negations, prepositions, and question words stay, since
// dropping them changes what the cue says.
const DROPPABLE = new Set([
  "a",
  "an",
  "the",
  "i",
  "i'm",
  "i've",
  "me",
  "my",
  "we",
  "you",
  "your",
  "he",
  "she",
  "it",
  "it's",
  "they",
  "that",
  "which",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "has",
  "have",
  "had",
  "do",
  "does",
  "did",
  "could",
  "would",
  "should",
  "can",
  "will",
  "really",
  "very",
  "just",
  "so",
  "also",
]);

const CLAUSE_END = /[,;:.!?]$/;

const plainWord = (word: string) => word.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");

// A line that fits a memory cue is kept as written. A longer one, such as a model that wrote a
// sentence anyway, loses its filler and ends at its first clause of at least the minimum words,
// or at the maximum, so it still reads at a glance.
export function memoryCue(text: string): string {
  const words = text.split(" ").filter((word) => word !== "");
  if (words.length <= MEMORY_CUE_MAX_WORDS && text.length <= MEMORY_CUE_MAX_CHARS) return text;
  const kept: string[] = [];
  for (const word of words.filter((candidate) => !DROPPABLE.has(plainWord(candidate)))) {
    kept.push(word);
    if (kept.length === MEMORY_CUE_WORDS.max) break;
    if (kept.length >= MEMORY_CUE_WORDS.min && CLAUSE_END.test(word)) break;
  }
  const cue = cutCue(kept.join(" "), MEMORY_CUE_MAX_CHARS).replace(/[,;:.]+$/, "");
  return `${cue.charAt(0).toUpperCase()}${cue.slice(1)}`;
}

// The verbs a memory cue leads with, as in "Cite 40ms p95 proof". They tell the wearer what to
// do with the point and are not said aloud, so repeats and echoes are matched on the rest.
const CUE_VERBS = contentWords(
  "acknowledge admit answer bring cite compare concede flag highlight keep link make mention name note offer pivot probe push raise say share slow stress thank tie",
);

export function cueKeyWords(text: string): Set<string> {
  return new Set([...contentWords(text)].filter((word) => !CUE_VERBS.has(word)));
}

export function cleanCueText(text: string): string {
  return memoryCue(toPrintableAscii(text));
}

const CUE_KINDS: ReadonlyArray<Cue["kind"]> = ["say", "ask", "fact", "steer"];
const LABELLED = /^(say|ask|fact|steer)\s*:\s*(.*)$/i;
// Fast cue models occasionally drop the colon after an uppercase kind label ("SAY Cite proof").
// Requiring uppercase here keeps ordinary prose ("Say this: hello") from matching.
const CAPS_LABELLED = /^(SAY|ASK|FACT|STEER)\s+(.*)$/;
const NONE = /^none[.!]?$/i;
const WRAPPING_QUOTE = /^(["'`])(.*)\1$/;
const BULLET = /^[-*\s]+/;

function unwrap(text: string): string {
  return text.trim().replace(WRAPPING_QUOTE, "$2").trim();
}

export function parseCueLine(raw: string): ParsedCue | null {
  const line = raw.split(/\r?\n/).find((candidate) => candidate.trim() !== "");
  if (line === undefined) return null;
  const bare = unwrap(toPrintableAscii(line).replace(BULLET, ""));
  if (NONE.test(bare)) return { type: "none" };
  const labelled = LABELLED.exec(bare) ?? CAPS_LABELLED.exec(bare);
  if (labelled === null) return null;
  const [, label = "", body = ""] = labelled;
  const kind = CUE_KINDS.find((candidate) => candidate === label.toLowerCase());
  const text = memoryCue(unwrap(body));
  if (kind === undefined || text === "") return null;
  return { type: "cue", cue: { kind, text } };
}

const WHO_LINE = /^who\s*:\s*(me|them|unsure)[.!]?$/i;

function whoOf(line: string): Who | null {
  const match = WHO_LINE.exec(unwrap(toPrintableAscii(line).replace(BULLET, "")));
  const who = match?.[1]?.toLowerCase();
  return who === "me" || who === "them" || who === "unsure" ? who : null;
}

// A WHO line and a cue line, in either order. Without a WHO line the model is taken to be
// unsure; a WHO line alone means no cue. An answer with neither is unreadable.
export function parseCueAnswer(raw: string): CueAnswer | null {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== "");
  const who = lines.map(whoOf).find((found) => found !== null) ?? null;
  const cue = lines
    .filter((line) => whoOf(line) === null)
    .map(parseCueLine)
    .find((parsed) => parsed !== null);
  if (cue === undefined) return who === null ? null : { who, cue: null };
  return { who: who ?? "unsure", cue: cue.type === "none" ? null : cue.cue };
}

const ANGLE_PREFIX = /^(?:you|me|say|angle)\s*:\s*/i;

// Lines compare as the cues they make, so a brief line matches the cue cut from it.
function said(lines: readonly string[], text: string): boolean {
  const wanted = cleanCueText(text).toLowerCase();
  return lines.some((line) => cleanCueText(line).toLowerCase() === wanted);
}

function draft(kind: Cue["kind"], text: string): CueDraft | null {
  const clean = cleanCueText(text);
  return clean === "" ? null : { kind, text: clean };
}

// Without a model, the first voice heard is taken for the wearer, since the wearer walks up
// and opens.
function whoByRules(turns: readonly CueTurn[]): Who {
  const wearerVoice = turns.find((turn) => turn.voice !== null)?.voice;
  const newest = turns.at(-1);
  if (newest === undefined || newest.voice === null || wearerVoice === undefined) return "unsure";
  return newest.voice === wearerVoice ? "me" : "them";
}

export function cueByRules(input: CueInput): CueAnswer {
  const who = whoByRules(input.turns);
  const newest = input.turns.at(-1);
  const turns =
    newest?.speaker === "unknown" && who !== "unsure"
      ? [...input.turns.slice(0, -1), { ...newest, speaker: who }]
      : input.turns;
  return { who, cue: cueFromTurns({ ...input, turns }) };
}

function cueFromTurns(input: CueInput): CueDraft | null {
  const { brief, turns, trigger, goal } = input;
  const used = [...input.cues.map((cue) => cue.text), ...input.avoid];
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
      .find((line) => !said(used, line));
    if (answer !== undefined) return draft("say", answer);
  }
  if (trigger === "them_spoke") return null;
  if (brief !== null && brief.ask !== "" && !said(used, brief.ask)) {
    return draft("ask", brief.ask);
  }
  return goal === "" ? null : draft("steer", `Goal: ${goal}`);
}
