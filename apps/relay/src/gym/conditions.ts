import { hash32, type Random } from "./random";
import { isContentWord } from "./words";

export type Who = "wearer" | "counterpart";

export type SpeakerCondition = "clean" | "merged" | "drifting";
export type NoiseLevel = "none" | "light" | "heavy";

export const SPEAKER_CONDITIONS: readonly SpeakerCondition[] = ["clean", "merged", "drifting"];
export const NOISE_LEVELS: readonly NoiseLevel[] = ["none", "light", "heavy"];

// Four tenths, three tenths, three tenths, by a hash of the id, so a scenario keeps its
// condition across runs and commits.
function tenths<T>(salt: string, id: string, [first, second, third]: readonly T[]): T {
  const bucket = hash32(`${salt}:${id}`) % 10;
  return (bucket < 4 ? first : bucket < 7 ? second : third) as T;
}

export function speakerConditionOf(id: string): SpeakerCondition {
  return tenths("speaker", id, SPEAKER_CONDITIONS);
}

export function noiseLevelOf(id: string): NoiseLevel {
  return tenths("noise", id, NOISE_LEVELS);
}

export const MAX_TURNS = 16;
// The wearer's voice id changes once, a third of the way into the longest conversation.
export const DRIFT_TURN = Math.floor(MAX_TURNS / 3);

// The diarization label each turn arrives with. The first voice heard is 0, the second 1.
// merged: after the first turn both people get the second label. drifting: the wearer gets a
// third label from DRIFT_TURN on.
export function voiceId(
  condition: SpeakerCondition,
  turnIndex: number,
  speaker: Who,
  opener: Who,
): number {
  const clean = speaker === opener ? 0 : 1;
  switch (condition) {
    case "clean":
      return clean;
    case "merged":
      return turnIndex === 0 ? clean : 1;
    case "drifting":
      return speaker === "wearer" && turnIndex >= DRIFT_TURN ? 2 : clean;
  }
}

const SOUND_ALIKE: Readonly<Record<string, string>> = {
  accept: "except",
  affect: "effect",
  effect: "affect",
  aloud: "allowed",
  allowed: "aloud",
  analysis: "analyses",
  assistance: "assistants",
  board: "bored",
  brake: "break",
  break: "brake",
  budget: "budge it",
  burst: "first",
  bursts: "birds",
  buy: "by",
  cache: "cash",
  cash: "cache",
  cell: "sell",
  sell: "cell",
  chip: "ship",
  ship: "chip",
  shipped: "chipped",
  cite: "site",
  site: "sight",
  claims: "climbs",
  clinic: "clinical",
  contract: "contact",
  contact: "contract",
  cost: "coast",
  costs: "coasts",
  customer: "costumer",
  customers: "costumers",
  data: "date",
  deadline: "dead line",
  eight: "ate",
  eighteen: "eighty",
  eighty: "eighteen",
  fair: "fare",
  feedback: "feed back",
  fifteen: "fifty",
  fifty: "fifteen",
  forty: "fourteen",
  fourteen: "forty",
  four: "for",
  handoff: "hand off",
  hear: "here",
  here: "hear",
  higher: "hire",
  hire: "higher",
  hour: "our",
  intern: "in turn",
  internship: "intern ship",
  knew: "new",
  new: "knew",
  know: "no",
  latency: "lately",
  launch: "lunch",
  lunch: "launch",
  lead: "led",
  led: "lead",
  lesson: "lessen",
  made: "maid",
  matrix: "metrics",
  metrics: "matrix",
  meet: "meat",
  mentor: "meant her",
  model: "modal",
  onboarding: "on boarding",
  one: "won",
  patience: "patients",
  patients: "patience",
  peace: "piece",
  piece: "peace",
  pilot: "pile it",
  pipeline: "pipe line",
  plan: "plant",
  plane: "plain",
  price: "prize",
  principal: "principle",
  principle: "principal",
  process: "progress",
  progress: "process",
  product: "produce",
  quote: "coat",
  radio: "ratio",
  ratio: "radio",
  raise: "race",
  real: "reel",
  renewal: "removal",
  review: "preview",
  right: "write",
  write: "right",
  roadmap: "road map",
  role: "roll",
  roll: "role",
  sale: "sail",
  salary: "celery",
  scale: "sale",
  scene: "seen",
  scope: "scoop",
  seed: "seat",
  sensor: "censor",
  sensors: "censors",
  sixteen: "sixty",
  sixty: "sixteen",
  some: "sum",
  steel: "steal",
  team: "teen",
  their: "there",
  there: "their",
  thirteen: "thirty",
  thirty: "thirteen",
  through: "threw",
  timeline: "time line",
  traffic: "graphic",
  user: "loser",
  users: "uses",
  waist: "waste",
  wait: "weight",
  weight: "wait",
  weak: "week",
  week: "weak",
  weather: "whether",
  whether: "weather",
  workflow: "work flow",
  would: "wood",
};

function matchCase(original: string, replacement: string): string {
  const first = original.charAt(0);
  return first === first.toUpperCase() && first !== first.toLowerCase()
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

// A word recognisers get wrong: a similar-sounding word from the table, else the singular of a
// plural, else the word unchanged.
export function soundAlike(word: string): string {
  const lower = word.toLowerCase();
  const listed = SOUND_ALIKE[lower];
  if (listed !== undefined) return matchCase(word, listed);
  if (/[^s]s$/.test(lower) && lower.length > 4) return word.slice(0, -1);
  return word;
}

const MIXED_CASE = /^[A-Za-z]*[a-z][A-Za-z]*[A-Z][A-Za-z0-9]*$/;
const CAPITALISED = /^[A-Z][a-z]+$/;

// "TurboML" becomes "turbo ml" and "smolGPT" "smol gpt"; a long name splits in two, as invented
// compound names do; a short name is dropped, as "I'm Om" was heard as "I'm".
export function mangleName(word: string): string {
  if (MIXED_CASE.test(word)) {
    return word
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .trim();
  }
  if (word.length >= 7) {
    const middle = Math.floor(word.length / 2);
    return `${word.slice(0, middle)} ${word.slice(middle).toLowerCase()}`;
  }
  return "";
}

type NoiseSpec = { wordRate: number; nameRate: number; dropStartRate: number };

const NOISE: Record<NoiseLevel, NoiseSpec> = {
  none: { wordRate: 0, nameRate: 0, dropStartRate: 0 },
  light: { wordRate: 1 / 15, nameRate: 0.25, dropStartRate: 0 },
  heavy: { wordRate: 1 / 8, nameRate: 0.4, dropStartRate: 0.15 },
};

const EDGE_PUNCTUATION = /^([^A-Za-z0-9]*)(.*?)([^A-Za-z0-9]*)$/;

// Recognition noise on one sentence, as a final segment would carry it.
export function applyNoise(sentence: string, level: NoiseLevel, random: Random): string {
  const spec = NOISE[level];
  if (level === "none") return sentence;
  let tokens = sentence.split(/\s+/).filter((token) => token !== "");
  if (tokens.length > 3 && random() < spec.dropStartRate) {
    tokens = tokens.slice(1 + Math.floor(random() * 2));
  }
  const noisy = tokens.map((token, index) => {
    const [, lead = "", core = "", trail = ""] = EDGE_PUNCTUATION.exec(token) ?? [];
    if (core === "") return token;
    const isName = MIXED_CASE.test(core) || (index > 0 && CAPITALISED.test(core));
    if (isName) {
      return random() < spec.nameRate ? `${lead}${mangleName(core)}${trail}` : token;
    }
    if (core.length >= 3 && isContentWord(core) && random() < spec.wordRate) {
      return `${lead}${soundAlike(core)}${trail}`;
    }
    return token;
  });
  return noisy
    .filter((token) => token.replace(/[^A-Za-z0-9]/g, "") !== "")
    .join(" ")
    .trim();
}

// Seconds before the wearer starts to reply: a fixed table, mean 1.35 s, from 0.4 to 4 s.
export const REPLY_DELAYS_MS: readonly number[] = [
  400, 600, 700, 800, 900, 1_000, 1_100, 1_200, 1_300, 1_400, 1_500, 1_800, 2_200, 4_000,
];

export function replyDelayMs(random: Random): number {
  return REPLY_DELAYS_MS[Math.floor(random() * REPLY_DELAYS_MS.length)] as number;
}

// Speech recognition finalises a line about 0.6 s after it is spoken (measured on Nov 26).
export const STT_DELAY_MS = 600;
// A speaker can still steer a sentence they have just begun.
export const STEER_GRACE_MS = 1_500;

export function isInTime(latencyMs: number, replyDelay: number): boolean {
  return latencyMs <= replyDelay + STEER_GRACE_MS;
}
