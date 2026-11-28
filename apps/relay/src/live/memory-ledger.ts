import { type Brief, type IfAsked, MEMORY_CUE_WORDS, type Speaker } from "@backchannel/shared";
import { z } from "zod";
import { keepIfAsked } from "../briefs/draft";
import { IF_ASKED_PROMPT_CHARS } from "../briefs/prompt";
import { commitmentsOf } from "../debrief/draft";
import { toPrintableAscii } from "../ports/cue";
import { sentences, tidy } from "../text";
import { profileTerms } from "./conversation";
import { sharedWith } from "./words";

// The decider sees the last 6 turns and the cue writer the last 12, so in a long conversation the
// people named, the promises made, and the proof the wearer gave fall out of view. The ledger
// keeps them: a structural extractor updates it as each turn ends, and an optional fast model
// refines it in the background while the wearer talks.

export type MentionedPerson = { name: string; context: string; turnIndex: number };

export type ConversationLedger = {
  coveredPoints: string[];
  mentionedPeople: MentionedPerson[];
  commitments: string[];
  // Newest prediction first.
  rollingIfAsked: IfAsked[];
  // How many turns, from the first, the extractor has read.
  updatedThroughTurn: number;
};

export type LedgerTurn = { speaker: Speaker; text: string };

export const EMPTY_LEDGER: ConversationLedger = {
  coveredPoints: [],
  mentionedPeople: [],
  commitments: [],
  rollingIfAsked: [],
  updatedThroughTurn: 0,
};

// The matcher chose among 16 prepared questions as fast as among 4 (Nov 27).
export const LEDGER_LIMITS = {
  coveredPoints: 8,
  mentionedPeople: 6,
  commitments: 6,
  rollingIfAsked: 6,
  rollingPerRefresh: 3,
  lineChars: 80,
  contextWords: 6,
  summaryChars: 350,
  preparedAnswers: 16,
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
  return {
    ...ledger,
    coveredPoints,
    mentionedPeople,
    commitments,
    updatedThroughTurn: turns.length,
  };
}

// --- Background refiner ---------------------------------------------------------------------

const RefinementSchema = z.object({
  coveredPoints: z.array(z.string()).catch([]),
  mentionedPeople: z.array(z.object({ name: z.string(), context: z.string().catch("") })).catch([]),
  commitments: z.array(z.string()).catch([]),
  rollingIfAsked: z.array(z.object({ question: z.string(), answer: z.string() })).catch([]),
});

export type LedgerRefinement = z.infer<typeof RefinementSchema>;

const CUE_LENGTH = `${MEMORY_CUE_WORDS.min} to ${MEMORY_CUE_WORDS.max} words`;

export const LEDGER_REFINE_SYSTEM = [
  "You keep notes for someone wearing smart glasses during a live face-to-face conversation.",
  "Speech recognition mishears words and speaker labels, so read for meaning.",
  'Answer with one JSON object: {"coveredPoints": [], "mentionedPeople": [{"name": "", "context": ""}], "commitments": [], "rollingIfAsked": [{"question": "", "answer": ""}]}.',
  `coveredPoints: proof, numbers, and projects the wearer has already stated, each under ${LEDGER_LIMITS.lineChars} characters.`,
  "mentionedPeople: people named other than the wearer and the other person, with the team or role said about them.",
  `commitments: next steps either side promised, each under ${LEDGER_LIMITS.lineChars} characters, starting Wearer: or Them:.`,
  `rollingIfAsked: up to ${LEDGER_LIMITS.rollingPerRefresh} follow-up questions the other person is most likely to ask next, given what the wearer just said, each at most ${IF_ASKED_PROMPT_CHARS.question} characters, with an answer that is a memory cue of ${CUE_LENGTH} led by a verb, such as Cite 1,200 weekly users.`,
  "Every claim about the wearer comes from the profile or the brief, word for word where numbers and names are concerned. Invent nothing; when the profile has no answer, the cue concedes, such as Admit gap, offer to learn.",
  "Leave a list empty rather than guess. Plain ASCII.",
].join(" ");

const REFINE_TURNS = 16;

export type LedgerRefineInput = {
  turns: readonly LedgerTurn[];
  brief: Brief | null;
  wearerSummary: string;
  ledger: ConversationLedger;
};

const LABELS: Record<Speaker, string> = { me: "Wearer", them: "Them", unknown: "Unknown" };

export function ledgerRefineMessage({
  turns,
  brief,
  wearerSummary,
  ledger,
}: LedgerRefineInput): string {
  const notes = formatLedgerContext(ledger, Number.MAX_SAFE_INTEGER);
  return [
    `Wearer profile: ${wearerSummary.trim() === "" ? "(none)" : tidy(wearerSummary, 1_500)}`,
    brief === null
      ? "Brief: (none)"
      : `Brief on ${brief.person.name}, ${brief.person.company}: ${brief.person.headline}. Goal: ${brief.goal}. The ask: ${brief.ask}`,
    `Notes so far:\n${notes === "" ? "(none)" : notes}`,
    "Transcript, newest last:",
    ...turns.slice(-REFINE_TURNS).map((turn) => `${LABELS[turn.speaker]}: ${tidy(turn.text, 300)}`),
  ].join("\n");
}

export type LedgerGenerateRequest = { system: string; user: string; signal: AbortSignal };

// Any fast model. It answers with the JSON object, or text that holds it.
export type LedgerGenerator = (request: LedgerGenerateRequest) => Promise<unknown>;

export function readLedgerRefinement(answer: unknown): LedgerRefinement | null {
  let value = answer;
  if (typeof answer === "string") {
    const json = /\{[\s\S]*\}/.exec(answer)?.[0];
    try {
      value = json === undefined ? null : JSON.parse(json);
    } catch {
      value = null;
    }
  }
  const parsed = RefinementSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const wordCount = (text: string) => text.split(" ").filter((word) => word !== "").length;

// Merges a model's notes into the ledger as it is now, which may have moved on since the call
// started. Fresh predictions go first; everything else only adds.
export function mergeRefinement(
  ledger: ConversationLedger,
  refinement: LedgerRefinement,
  brief: Brief | null,
  wearerName = "",
): ConversationLedger {
  const own = new Set(lowerWords(`${wearerName} ${brief?.person.name ?? ""}`));
  const people = refinement.mentionedPeople
    .map(({ name, context }) => ({ name: clip(name, 40), context: clip(context) }))
    .filter(({ name }) => name.split(" ").every(isNameWord))
    .filter(({ name }) => !lowerWords(name).every((word) => own.has(word)));
  const fresh = keepIfAsked(refinement.rollingIfAsked, {
    opener: brief?.opener ?? "",
    ask: brief?.ask ?? "",
  })
    .filter(({ answer }) => wordCount(answer) >= MEMORY_CUE_WORDS.min)
    .filter(({ answer }) => wordCount(answer) <= MEMORY_CUE_WORDS.max)
    .slice(0, LEDGER_LIMITS.rollingPerRefresh);
  const freshKeys = new Set(fresh.map(({ question }) => key(question)));
  return {
    coveredPoints: addLines(
      ledger.coveredPoints,
      refinement.coveredPoints.map((line) => clip(line)),
      LEDGER_LIMITS.coveredPoints,
    ),
    mentionedPeople: people.reduce(
      (all, person) =>
        addPerson(all, { ...person, turnIndex: Math.max(0, ledger.updatedThroughTurn - 1) }),
      ledger.mentionedPeople,
    ),
    commitments: addLines(
      ledger.commitments,
      refinement.commitments.map((line) => clip(line)),
      LEDGER_LIMITS.commitments,
    ),
    rollingIfAsked: [
      ...fresh,
      ...ledger.rollingIfAsked.filter(({ question }) => !freshKeys.has(key(question))),
    ].slice(0, LEDGER_LIMITS.rollingIfAsked),
    updatedThroughTurn: ledger.updatedThroughTurn,
  };
}

export type LedgerRefinerOptions = {
  // Without a generator the refiner does nothing and the structural ledger stands alone.
  generate: LedgerGenerator | null;
  // The ledger as it is now, read when a call starts and again when it returns.
  read(): ConversationLedger;
  write(ledger: ConversationLedger): void;
  wearerName?: string;
  timeoutMs?: number;
  minNewTurns?: number;
};

export type LedgerRefiner = {
  // Never rejects. Resolves once this call, or the call it joined, has finished.
  refresh(turns: readonly LedgerTurn[], brief: Brief | null, wearerSummary: string): Promise<void>;
  // Stops the call in flight and every later one, as when the conversation ends.
  abort(): void;
  busy(): boolean;
};

type RefreshArgs = { turns: readonly LedgerTurn[]; brief: Brief | null; wearerSummary: string };

// Meant to run while the wearer talks, off the path of any cue: one call at a time, and a
// refresh that arrives during a call waits and runs once after it with the newest turns.
export function createLedgerRefiner(options: LedgerRefinerOptions): LedgerRefiner {
  const { generate, read, write, wearerName, timeoutMs = 4_000, minNewTurns = 2 } = options;
  const stop = new AbortController();
  let lastRunTurns = 0;
  let running: Promise<void> | null = null;
  let waiting: RefreshArgs | null = null;
  const due = (args: RefreshArgs | null): args is RefreshArgs =>
    args !== null && args.turns.length - lastRunTurns >= minNewTurns;

  async function call(args: RefreshArgs, model: LedgerGenerator): Promise<void> {
    lastRunTurns = args.turns.length;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = AbortSignal.any([stop.signal, timeout.signal]);
    const ended = new Promise<null>((resolve) => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
    });
    try {
      const user = ledgerRefineMessage({ ...args, ledger: read() });
      const answer = await Promise.race([
        model({ system: LEDGER_REFINE_SYSTEM, user, signal }),
        ended,
      ]);
      const refinement = signal.aborted ? null : readLedgerRefinement(answer);
      if (refinement !== null) write(mergeRefinement(read(), refinement, args.brief, wearerName));
    } catch {
      // A failed refinement leaves the ledger as it was.
    } finally {
      clearTimeout(timer);
    }
  }

  async function drain(first: RefreshArgs, model: LedgerGenerator): Promise<void> {
    let next: RefreshArgs | null = first;
    while (next !== null && !stop.signal.aborted) {
      await call(next, model);
      next = due(waiting) ? waiting : null;
      waiting = null;
    }
    running = null;
  }

  return {
    refresh(turns, brief, wearerSummary) {
      const args = { turns, brief, wearerSummary };
      if (generate === null || stop.signal.aborted) return Promise.resolve();
      if (running !== null) {
        waiting = args;
        return running;
      }
      if (!due(args)) return Promise.resolve();
      running = drain(args, generate);
      return running;
    },
    abort() {
      waiting = null;
      stop.abort();
    },
    busy: () => running !== null,
  };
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

// The brief's prepared answers, then the rolling predictions, for the fast matcher. A rolling
// question the brief already holds is dropped.
export function mergedPreparedAnswers(brief: Brief | null, ledger: ConversationLedger): IfAsked[] {
  const seen = new Set<string>();
  return [...(brief?.ifAsked ?? []), ...ledger.rollingIfAsked]
    .filter(({ question }) => {
      const asked = key(question);
      if (asked === "" || seen.has(asked)) return false;
      seen.add(asked);
      return true;
    })
    .slice(0, LEDGER_LIMITS.preparedAnswers);
}
