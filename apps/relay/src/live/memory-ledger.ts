import { type Brief, type Speaker, sharedWith } from "@backchannel/shared";
import { commitmentsOf } from "../debrief/draft";
import { toPrintableAscii } from "../ports/cue";
import { sentences, tidy } from "../text";
import { profileTerms } from "./conversation";

// The decider sees the last 6 turns and the cue writer the last 12, so in a long conversation the
// people named, the promises made, and the proof the wearer gave fall out of view. The ledger
// keeps them: a structural extractor updates it as each turn ends.

export type MentionedPerson = { name: string; context: string; turnIndex: number };

export type ConversationLedger = {
  coveredPoints: string[];
  mentionedPeople: MentionedPerson[];
  commitments: string[];
  // How many turns, from the first, the extractor has read.
  updatedThroughTurn: number;
};

export type LedgerTurn = { speaker: Speaker; text: string };

export const EMPTY_LEDGER: ConversationLedger = {
  coveredPoints: [],
  mentionedPeople: [],
  commitments: [],
  updatedThroughTurn: 0,
};

export const LEDGER_LIMITS = {
  coveredPoints: 8,
  mentionedPeople: 6,
  commitments: 6,
  lineChars: 80,
  contextWords: 6,
  summaryChars: 350,
} as const;

const key = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const clip = (text: string, maxChars: number = LEDGER_LIMITS.lineChars) =>
  tidy(toPrintableAscii(text), maxChars);

const lowerWords = (text: string) =>
  key(text)
    .split(" ")
    .filter((word) => word !== "");

// A line that shares most of its content with an earlier one adds nothing. The earliest
// lines are kept, since the newest are still in the transcript the models see.
function addLines(lines: readonly string[], added: readonly string[], limit: number): string[] {
  const kept = [...lines];
  for (const line of added) {
    if (kept.length >= limit) break;
    const repeats = kept.some((old) => key(old) === key(line) || sharedWith(line, old) >= 0.8);
    if (key(line) !== "" && !repeats) kept.push(line);
  }
  return kept;
}

// A later full name upgrades an earlier shorter one, so "Sam" then "Sam McAndish" is one person.
function addPerson(people: MentionedPerson[], person: MentionedPerson): MentionedPerson[] {
  const name = key(person.name);
  const same = people.findIndex(({ name: known }) => {
    const old = key(known);
    return old === name || old.startsWith(`${name} `) || name.startsWith(`${old} `);
  });
  const existing = people[same];
  if (existing === undefined) {
    return people.length >= LEDGER_LIMITS.mentionedPeople ? people : [...people, person];
  }
  const merged = {
    ...existing,
    name: person.name.length > existing.name.length ? person.name : existing.name,
    context: existing.context === "" ? person.context : existing.context,
  };
  return people.map((entry, at) => (at === same ? merged : entry));
}

// --- Structural extractor -------------------------------------------------------------------

const NAME_WORD = /^[A-Z][a-z]*(?:['-]?[A-Z][a-z]+)*$/;
const SENTENCE_END = /[.!?]$/;
const CLAUSE_END = /[,.;:!?)]$/;

// coreEnd is where the word ends without its punctuation.
type Word = { core: string; raw: string; coreEnd: number };

function wordsOf(text: string): Word[] {
  return [...text.matchAll(/\S+/g)].map((match) => {
    const raw = match[0];
    const core = raw.replace(/^[^A-Za-z']+|[^A-Za-z]+$/g, "").replace(/'s$/, "");
    return { core, raw, coreEnd: match.index + raw.indexOf(core) + core.length };
  });
}

const isNameWord = (core: string) => NAME_WORD.test(core) && /[a-z]/.test(core);

// The clause after a name, as in "from the AI department" or "our head of design".
function contextAfter(rest: string): string {
  const clause = rest.replace(/^(?:'s)?[\s,]+/, "").split(/[,.;:!?]/)[0] ?? "";
  return clip(clause.split(/\s+/).slice(0, LEDGER_LIMITS.contextWords).join(" "));
}

// Runs of two or three capitalised words that are not a known name, project, or place. A word
// that starts a sentence is capitalised by grammar, so it never starts a name.
function peopleIn(
  text: string,
  known: ReadonlySet<string>,
): Array<Omit<MentionedPerson, "turnIndex">> {
  const plain = text.replace(/[\u2018\u2019]/g, "'");
  const words = wordsOf(plain);
  const found: Array<Omit<MentionedPerson, "turnIndex">> = [];
  let run: Word[] = [];
  const flush = () => {
    const last = run.at(-1);
    const lowered = run.map((word) => word.core.toLowerCase());
    if (
      last !== undefined &&
      run.length >= 2 &&
      run.length <= 3 &&
      !lowered.some((w) => known.has(w))
    ) {
      found.push({
        name: run.map((word) => word.core).join(" "),
        context: contextAfter(plain.slice(last.coreEnd)),
      });
    }
    run = [];
  };
  words.forEach((word, at) => {
    const startsSentence = at === 0 || SENTENCE_END.test(words[at - 1]?.raw ?? "");
    if (!isNameWord(word.core) || startsSentence) flush();
    if (isNameWord(word.core) && !startsSentence) run.push(word);
    if (CLAUSE_END.test(word.raw)) flush();
  });
  flush();
  return found;
}

// Capitalised words in the profile and the brief, the wearer's and the other person's names
// among them: the conversation names these, and none is a new person.
function knownWords(brief: Brief | null, wearerName: string, wearerSummary: string): Set<string> {
  const briefText =
    brief === null
      ? []
      : [
          brief.person.name,
          brief.person.company,
          brief.person.headline,
          brief.opener,
          brief.ask,
          ...brief.angle,
          ...brief.history,
          ...brief.hooks.map((hook) => hook.text),
        ];
  return new Set(
    wordsOf([wearerName, wearerSummary, ...briefText].join(" "))
      .map((word) => word.core)
      .filter((core) => /^[A-Z]/.test(core))
      .map((core) => core.toLowerCase()),
  );
}

// The wearer's sentences that carry proof: a number, a project from the profile, or the ask.
function pointsIn(text: string, brief: Brief | null, terms: ReadonlySet<string>): string[] {
  return sentences(text).flatMap((sentence) => {
    if (brief !== null && brief.ask !== "" && sharedWith(brief.ask, sentence) >= 0.5) {
      return [clip(`Ask made: ${sentence}`)];
    }
    const proof = /\d/.test(sentence) || lowerWords(sentence).some((word) => terms.has(word));
    return proof && !sentence.endsWith("?") ? [clip(sentence)] : [];
  });
}

const OWNERS = { me: "Wearer", them: "Them" } as const;

export type LedgerContext = { wearerName?: string; wearerSummary?: string };

// Reads the turns after ledger.updatedThroughTurn, with no model call. Pass finished turns only:
// a turn is read once.
export function extractLedgerUpdate(
  ledger: ConversationLedger,
  turns: readonly LedgerTurn[],
  brief: Brief | null,
  { wearerName = "", wearerSummary = "" }: LedgerContext = {},
): ConversationLedger {
  if (turns.length <= ledger.updatedThroughTurn) return ledger;
  const known = knownWords(brief, wearerName, wearerSummary);
  const terms = new Set(profileTerms(wearerSummary, wearerName).map((term) => term.toLowerCase()));
  let { coveredPoints, mentionedPeople, commitments } = ledger;
  turns.slice(ledger.updatedThroughTurn).forEach((turn, offset) => {
    const turnIndex = ledger.updatedThroughTurn + offset;
    for (const person of peopleIn(turn.text, known)) {
      mentionedPeople = addPerson(mentionedPeople, { ...person, turnIndex });
    }
    const promised = commitmentsOf([turn]).map(({ owner, text }) =>
      clip(`${OWNERS[owner]}: ${text.replace(/[.!]+$/, "")}`),
    );
    commitments = addLines(commitments, promised, LEDGER_LIMITS.commitments);
    if (turn.speaker === "me") {
      const points = pointsIn(turn.text, brief, terms);
      coveredPoints = addLines(coveredPoints, points, LEDGER_LIMITS.coveredPoints);
    }
  });
  return { coveredPoints, mentionedPeople, commitments, updatedThroughTurn: turns.length };
}

// --- Formatting -----------------------------------------------------------------------------

// A compact note for a model prompt: whole items only, taken in turn from each section so every
// section shows when space is short.
export function formatLedgerContext(
  ledger: ConversationLedger,
  maxChars: number = LEDGER_LIMITS.summaryChars,
): string {
  const sections: Array<[string, string[]]> = [
    [
      "People mentioned",
      ledger.mentionedPeople.map(({ name, context }) =>
        context === "" ? name : `${name} (${context})`,
      ),
    ],
    ["Commitments", ledger.commitments],
    ["Wearer already covered", ledger.coveredPoints],
  ];
  const taken: string[][] = sections.map(() => []);
  const render = () =>
    sections
      .flatMap(([title], at) => {
        const items = taken[at] ?? [];
        return items.length === 0 ? [] : [`${title}: ${items.join("; ")}`];
      })
      .join("\n");
  const rounds = Math.max(0, ...sections.map(([, items]) => items.length));
  for (let round = 0; round < rounds; round += 1) {
    sections.forEach(([, items], at) => {
      const item = items[round];
      const list = taken[at];
      if (item === undefined || list === undefined) return;
      list.push(toPrintableAscii(item));
      if (render().length > maxChars) list.pop();
    });
  }
  return render();
}
