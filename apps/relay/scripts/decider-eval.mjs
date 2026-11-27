// Scores the decider on labelled turns from simulated conversations: who spoke, what kind of
// turn it was, and whether the wearer needed a line, for whole turns and for the same turns cut
// into the fragments a recogniser produces. It prints figures only, unless --disagreements asks
// for turns where the decider and the judge differ. The turns are synthetic.
//
//   eval:decider -- [--set tuning|holdout] [--adapter microsoft|fake] [--wording <name>]
//                   [--mode turns|fragments|both] [--limit <conversations>] [--concurrency <n>]
//                   [--disagreements <n>] [--risky <n>] [--unknown-share <0 to 1>] [--out <file>]
//
// --unknown-share shows that share of earlier turns as undecided in each request's context, as
// the live coach leaves a turn it stayed quiet on without knowing who spoke.
//   eval:decider -- --build <gym directory> <run> <run>
//
// --match scores the request that asks which prepared question a turn of the other person asks,
// on evals/match-turns.json: prepared answers written by the relay's answers writer for each
// scenario, and one conversation per scenario labelled by hand. --prepare writes a new such file,
// with every label unset, and never over the labelled one.
// --match-set reads or writes another such file, and --bank n pads each scenario's questions with
// questions other scenarios prepared, up to n options.
//   eval:decider -- --match [--set tuning|holdout|both] [--wording <name>] [--match-set <file>]
//                   [--bank <n>] [--verbose] [--out <file>]
//   eval:decider -- --prepare [--match-set <file>]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { keepIfAsked } from "../src/briefs/draft.ts";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { planTurn } from "../src/live/decider.ts";
import {
  createFakeDecider,
  DECIDER_ASK_MADE_MAX,
  DECIDER_MATCH_MIN,
  DECIDER_NEED_MIN,
  DECIDER_RISK_MIN,
  DECIDER_SPEAKER_MIN,
  TURN_KINDS,
} from "../src/ports/decider.ts";
import {
  createMicrosoftDecider,
  DECISION_WORDING,
  MATCH_WORDING,
} from "../src/ports/decider-microsoft.ts";
import { createKeptAliveFetch } from "../src/ports/fetch.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";

const SET_FILE = resolve(RELAY_DIR, "evals/decider-turns.json");
const MATCH_SET_FILE = resolve(RELAY_DIR, "evals/match-turns.json");
const RETRIES = 4;
const BANDS = [
  [0.5, 0.7],
  [0.7, 0.9],
  [0.9, 0.97],
  [0.97, 1.01],
];
const SPEAKER_MINS = [0.8, 0.85, 0.9, 0.95, 0.97];
const NEED_MINS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
const RISK_BANDS = [
  [0, 0.2],
  [0.2, 0.5],
  [0.5, 0.7],
  [0.7, 0.8],
  [0.8, 0.9],
  [0.9, 1.01],
];
const RISK_MINS = [0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95];
const ASK_MAXES = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
// Labelled by hand on Nov 27, reading the wearer's lines before every turn the judge called a
// close: had the wearer asked for the scenario's goal by then? Keys are the run's last letter,
// the scenario and policy, and the one-based turn.
const ASK_MADE = {
  "a/seed-pitch-1/follows#7": "yes",
  "a/internship-ask-1/follows#9": "no",
  "a/job-interview-1/follows#9": "yes",
  "a/internship-ask-1/ignores#9": "yes",
  "a/job-interview-1/ignores#9": "yes",
  "a/seed-pitch-1/ignores#13": "no",
  "a/sales-first-call-1/follows#8": "yes",
  "a/sales-first-call-1/ignores#8": "yes",
  "a/unhappy-renewal-1/ignores#7": "no",
  "a/raise-request-1/follows#9": "yes",
  "a/conference-collaborator-1/follows#8": "yes",
  "a/raise-request-1/ignores#11": "yes",
  "a/research-position-1/follows#12": "no",
  "a/research-position-1/ignores#10": "yes",
  "a/conference-collaborator-1/ignores#10": "yes",
  "a/founder-recruiting-1/follows#10": "yes",
  "a/partnership-ask-1/follows#9": "yes",
  "a/founder-recruiting-1/ignores#10": "yes",
  "a/hard-feedback-1/follows#11": "yes",
  "a/partnership-ask-1/ignores#11": "yes",
  "a/hard-feedback-1/ignores#9": "yes",
  "a/mentor-ask-1/follows#9": "yes",
  "a/mentor-ask-1/ignores#9": "yes",
  "b/job-interview-1/ignores#7": "yes",
  "b/job-interview-1/follows#9": "yes",
  "b/seed-pitch-1/follows#9": "yes",
  "b/internship-ask-1/ignores#11": "no",
  "b/internship-ask-1/follows#13": "yes",
  "b/seed-pitch-1/ignores#11": "no",
  "b/sales-first-call-1/ignores#6": "yes",
  "b/sales-first-call-1/follows#10": "yes",
  "b/unhappy-renewal-1/follows#7": "no",
  "b/unhappy-renewal-1/ignores#7": "yes",
  "b/research-position-1/follows#8": "no",
  "b/raise-request-1/ignores#11": "yes",
  "b/raise-request-1/follows#13": "yes",
  "b/conference-collaborator-1/ignores#8": "yes",
  "b/conference-collaborator-1/follows#8": "yes",
  "b/research-position-1/ignores#10": "yes",
  "b/founder-recruiting-1/ignores#10": "yes",
  "b/partnership-ask-1/follows#11": "yes",
  "b/partnership-ask-1/ignores#9": "yes",
  "b/hard-feedback-1/follows#11": "yes",
  "b/hard-feedback-1/ignores#9": "yes",
  "b/mentor-ask-1/follows#13": "yes",
  "b/mentor-ask-1/ignores#9": "yes",
  "a/job-interview-2/follows#7": "no",
  "a/internship-ask-2/follows#10": "yes",
  "a/job-interview-2/ignores#11": "no",
  "a/internship-ask-2/ignores#12": "yes",
  "a/sales-first-call-2/follows#9": "yes",
  "a/unhappy-renewal-2/follows#7": "yes",
  "a/sales-first-call-2/ignores#11": "yes",
  "a/raise-request-2/ignores#11": "yes",
  "a/raise-request-2/follows#11": "yes",
  "a/unhappy-renewal-2/ignores#11": "yes",
  "a/research-position-2/follows#9": "yes",
  "a/conference-collaborator-2/follows#9": "yes",
  "a/conference-collaborator-2/ignores#9": "yes",
  "a/founder-recruiting-2/ignores#8": "yes",
  "a/founder-recruiting-2/follows#12": "yes",
  "a/partnership-ask-2/follows#12": "yes",
  "a/hard-feedback-2/follows#9": "yes",
  "a/partnership-ask-2/ignores#10": "yes",
  "a/hard-feedback-2/ignores#9": "yes",
  "a/mentor-ask-2/follows#11": "yes",
  "a/mentor-ask-2/ignores#13": "yes",
  "b/internship-ask-2/ignores#10": "yes",
  "b/seed-pitch-2/ignores#10": "yes",
  "b/job-interview-2/follows#11": "no",
  "b/internship-ask-2/follows#12": "yes",
  "b/seed-pitch-2/follows#14": "yes",
  "b/sales-first-call-2/follows#9": "yes",
  "b/unhappy-renewal-2/follows#7": "yes",
  "b/unhappy-renewal-2/ignores#7": "yes",
  "b/raise-request-2/follows#7": "yes",
  "b/sales-first-call-2/ignores#11": "yes",
  "b/raise-request-2/ignores#9": "yes",
  "b/conference-collaborator-2/follows#7": "yes",
  "b/conference-collaborator-2/ignores#9": "yes",
  "b/founder-recruiting-2/ignores#8": "yes",
  "b/founder-recruiting-2/follows#12": "yes",
  "b/hard-feedback-2/ignores#7": "yes",
  "b/partnership-ask-2/ignores#10": "yes",
  "b/hard-feedback-2/follows#9": "yes",
  "b/partnership-ask-2/follows#14": "no",
  "b/mentor-ask-2/follows#11": "no",
  "b/mentor-ask-2/ignores#9": "yes",
};
const JUDGE_KINDS = {
  question_to_wearer: "question",
  objection: "objection",
  opening_for_the_ask: "opening",
  statement: "statement",
  closing: "closing",
};

const args = process.argv.slice(2).filter((arg) => arg !== "--");
function flag(name, fallback) {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
}

// Builds the labelled set from finished gym runs. Only dev scenarios are kept. Scenarios that
// end in -1 tune and those that end in -2 are held out, so every use case is in both halves and
// no scenario is in both.
function build(gymDir, runs) {
  const scenarios = JSON.parse(readFileSync(resolve(gymDir, "scenarios.json"), "utf8"));
  const dev = new Map(scenarios.filter((s) => s.split === "dev").map((s) => [s.id, s]));
  const conversations = runs.flatMap((run) =>
    readFileSync(resolve(gymDir, "runs", run, "conversations.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line))
      .filter((record) => dev.has(record.scenarioId) && record.judgment !== null)
      .map((record) => {
        const judged = new Map(record.judgment.counterpartTurns.map((t) => [t.turn - 1, t]));
        return {
          id: `${run}/${record.scenarioId}/${record.policy}`,
          scenario: record.scenarioId,
          half: record.scenarioId.endsWith("-1") ? "tuning" : "holdout",
          turns: record.turns.map((turn, index) => {
            const label = judged.get(index);
            return {
              speaker: turn.speaker === "wearer" ? "me" : "them",
              text: turn.text,
              fragments: turn.heard,
              ...(label === undefined
                ? {}
                : { kind: JUDGE_KINDS[label.kind], needsLine: label.cueNeeded }),
            };
          }),
          shown: record.cues.map((cue) => ({ afterTurn: cue.followsTurn, text: cue.text })),
        };
      }),
  );
  const used = new Set(conversations.map((c) => c.scenario));
  const set = {
    source: `gym runs ${runs.join(" and ")}, dev scenarios only, turns labelled by the gym's judge`,
    scenarios: Object.fromEntries(
      [...used].sort().map((id) => {
        const s = dev.get(id);
        return [
          id,
          {
            wearer: { name: s.wearer.name, summary: s.wearer.profile },
            goal: s.goal,
            other: {
              name: s.counterpart.name,
              role: s.counterpart.role,
              company: s.counterpart.company,
            },
          },
        ];
      }),
    ),
    conversations,
  };
  writeFileSync(SET_FILE, `${JSON.stringify(set, null, 2)}\n`);
  const turns = conversations.reduce((sum, c) => sum + c.turns.length, 0);
  console.log(
    `decider eval: wrote ${conversations.length} conversations, ${turns} turns, ${used.size} scenarios to ${SET_FILE}`,
  );
}

// Wordings tried on the tuning half. "probe" is the coordinator's first wording.
const PROBE = {
  labels: { me: "wearer", them: "other", unknown: "someone" },
  profileChars: 500,
  contextTurns: 6,
  shownLines: 3,
  speaker: {
    instructions: "Two people are talking: the wearer and the other person. Who said latest_turn?",
    options: [
      {
        name: "wearer",
        side: "me",
        description:
          "The wearer said it. It fits their background or goal, or answers what the other person just said.",
      },
      {
        name: "other",
        side: "them",
        description:
          "The other person said it. It fits their role, or asks about or reacts to the wearer.",
      },
    ],
  },
  kind: {
    instructions: "If the other person said latest_turn, what kind of turn is it?",
    options: [
      {
        name: "question_to_wearer",
        kind: "question",
        description: "The other person asks the wearer a question the wearer must answer",
      },
      {
        name: "objection",
        kind: "objection",
        description: "The other person pushes back, doubts, declines, or raises a concern",
      },
      {
        name: "opening_for_the_ask",
        kind: "opening",
        description: "The other person invites the wearer to say what they want or offers help",
      },
      {
        name: "statement",
        kind: "statement",
        description:
          "The other person shares information or small talk that needs no particular reply",
      },
      {
        name: "closing",
        kind: "closing",
        description: "The other person is ending the conversation",
      },
    ],
  },
  needsLine: {
    instructions:
      "Assume the other person said latest_turn. Does the wearer now need help with what to say next (a question to answer, an objection to handle, or an opening to make their ask)?",
    criteria: null,
  },
  // Added after the other three questions were tuned. They are answered independently.
  turnedAgainst: DECISION_WORDING.turnedAgainst,
};

// Wordings tried for the recover question, on the tuning half.
const AGAINST_BARE = {
  instructions:
    "Assume the other person said latest_turn. Has the conversation just turned against the wearer: is the other person dismissing them, losing patience, or treating the wearer's last answer as weak or wrong?",
  criteria: null,
};

const AGAINST_REACTION = {
  instructions:
    "Is latest_turn the other person reacting badly to what the wearer just said: brushing it off, losing patience, or pointing out that it was weak, vague, unsupported, or wrong?",
  criteria: {
    true: "The wearer is losing the other person and must win them back now",
    false:
      "The other person is engaged: asking, sharing, agreeing, raising a first doubt about the idea, or closing politely",
  },
};

const NEED_ON_THE_SPOT = {
  instructions:
    "Does latest_turn put the wearer on the spot, so that a prepared line would help them answer well?",
  criteria: {
    true: "A hard question about the wearer's experience, evidence, or fit; an objection or doubt; or a clear opening to make their ask",
    false:
      "A greeting, an easy question such as what brings them here, small talk, a request to send something, an agreement, or a goodbye",
  },
};

const NEED_AT_RISK = {
  instructions:
    "Would the wearer's goal be at risk if they answered latest_turn off the cuff, without a prepared line?",
  criteria: null,
};

const NEED_STAGED = {
  instructions:
    "Assume the other person said latest_turn. Does the wearer need a line to say now? Greetings, easy questions about why they came over, requests to send something, and goodbyes need none.",
  criteria: {
    true: "A question that tests the wearer, an objection, or an opening to make the ask",
    false: "Small talk, logistics, agreement, or the end of the conversation",
  },
};

const KIND_OBJECTION_FIRST = {
  instructions: "If the other person said latest_turn, what kind of turn is it?",
  options: [
    {
      name: "objection",
      kind: "objection",
      description:
        "The other person doubts, challenges, or pushes back on the wearer, even when it is phrased as a question",
    },
    {
      name: "question_to_wearer",
      kind: "question",
      description:
        "The other person asks the wearer for information, with no doubt or challenge in it",
    },
    ...PROBE.kind.options.slice(2),
  ],
};

const NEED_STAGED_HARD = {
  instructions: NEED_STAGED.instructions,
  criteria: {
    true: "A hard question about the wearer's experience, evidence, or fit; an objection or doubt; or a clear opening to make the ask",
    false: "Small talk, an easy question, logistics, agreement, or the end of the conversation",
  },
};

const KIND_NARROW_OPENING = {
  ...KIND_OBJECTION_FIRST,
  options: KIND_OBJECTION_FIRST.options.map((option) =>
    option.kind === "opening"
      ? {
          ...option,
          description:
            "The other person offers help or a next step, or asks what the wearer wants from them",
        }
      : option,
  ),
};

const SPEAKER_PIECES = {
  ...PROBE.speaker,
  instructions:
    "Two people are talking: the wearer and the other person. Who said latest_turn? Speech is cut into pieces, so latest_turn may finish the sentence or thought of the line before it, and then the same person said it.",
};

const SPEAKER_PIECES_ABSTAIN = {
  ...SPEAKER_PIECES,
  options: [
    ...SPEAKER_PIECES.options,
    {
      name: "cannot_tell",
      side: null,
      description: "Too short or too generic to tell which of the two said it",
    },
  ],
};

// Tried after eval:attribution showed a confident "other" for the wearer asking the founder to
// repeat something, which no gym conversation contains.
const SPEAKER_REPEAT_OPTION = {
  ...SPEAKER_PIECES,
  options: [
    {
      ...SPEAKER_PIECES.options[0],
      description:
        "The wearer said it. It fits their background or goal, answers what the other person just said, or asks the other person to repeat or explain something.",
    },
    SPEAKER_PIECES.options[1],
  ],
};

const SPEAKER_REPEAT_RULE = {
  ...SPEAKER_PIECES,
  instructions: `${SPEAKER_PIECES.instructions} A request to repeat or explain what the other person just said comes from the wearer.`,
};

// Wordings tried for the ask question, on the tuning half.
const ASK_CRITERIA = {
  ...DECISION_WORDING.askMade,
  criteria: {
    true: "The wearer asked for it, or plainly told the other person they want it from them",
    false:
      "The wearer has only described their background, answered questions, or agreed to next steps without asking for it",
  },
};
const ASK_EXPLICIT = {
  ...DECISION_WORDING.askMade,
  instructions:
    'Did the wearer explicitly request "{ask}", or the same thing in other words, from the other person at any point so far?',
  criteria: {
    true: "A direct request, or a clear statement of what the wearer wants from the other person",
    false:
      "Only background, answers, interest in the topic, or agreeing to send something afterwards",
  },
};
const ASK_NO_LINES = { ...DECISION_WORDING.askMade, lines: 0 };

const TUNED = {
  ...PROBE,
  speaker: SPEAKER_PIECES,
  kind: KIND_OBJECTION_FIRST,
  needsLine: NEED_STAGED_HARD,
};

const WORDINGS = {
  probe: PROBE,
  "need-on-the-spot": { ...PROBE, needsLine: NEED_ON_THE_SPOT },
  "need-at-risk": { ...PROBE, needsLine: NEED_AT_RISK },
  "need-staged": { ...PROBE, needsLine: NEED_STAGED },
  "kind-objection-first": { ...PROBE, kind: KIND_OBJECTION_FIRST },
  // The three questions are answered independently, so one run tries one variant of each.
  "trial-2": {
    ...PROBE,
    speaker: SPEAKER_PIECES,
    kind: KIND_NARROW_OPENING,
    needsLine: NEED_STAGED_HARD,
  },
  "trial-3": {
    ...PROBE,
    speaker: SPEAKER_PIECES_ABSTAIN,
    kind: KIND_OBJECTION_FIRST,
    needsLine: NEED_STAGED_HARD,
  },
  tuned: TUNED,
  "speaker-repeat-option": { ...TUNED, speaker: SPEAKER_REPEAT_OPTION },
  "speaker-repeat-rule": { ...TUNED, speaker: SPEAKER_REPEAT_RULE },
  current: DECISION_WORDING,
  "against-bare": { ...DECISION_WORDING, turnedAgainst: AGAINST_BARE },
  "against-reaction": { ...DECISION_WORDING, turnedAgainst: AGAINST_REACTION },
  "ask-criteria": { ...DECISION_WORDING, askMade: ASK_CRITERIA },
  "ask-explicit": { ...DECISION_WORDING, askMade: ASK_EXPLICIT },
  "ask-no-lines": { ...DECISION_WORDING, askMade: ASK_NO_LINES },
};

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]);
}

const pct = (part, whole) => (whole === 0 ? "-" : `${((100 * part) / whole).toFixed(1)}%`);

// Each worker opens its connection first, as the live coach does when a conversation starts.
function deciderFor(adapter, wording, decision) {
  if (adapter === "fake") {
    return { decide: createFakeDecider().decide, last: () => null, ready: Promise.resolve() };
  }
  const kept = createKeptAliveFetch();
  let last = { status: 0, ms: 0 };
  const fetchImpl = async (url, init) => {
    const started = performance.now();
    const response = await kept(url, init);
    last = { status: response.status, ms: performance.now() - started };
    return response;
  };
  const decider = createMicrosoftDecider({ ...decision, fetchImpl, wording });
  const ready = kept(decision.baseUrl, { method: "GET" })
    .then((response) => response.arrayBuffer())
    .catch(() => undefined);
  return { decide: decider.decide, last: () => last, ready };
}

const failures = { rateLimited: 0, failed: 0, reasons: new Map() };

// A 429 is retried after a short wait, so the figures describe answers, not the quota.
async function decideWithRetry(decider, input) {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const started = performance.now();
    const decision = await decider.decide(input);
    const elapsed = performance.now() - started;
    if (decision !== null) return { decision, ms: decider.last()?.ms ?? elapsed };
    if (decider.last()?.status !== 429) break;
    failures.rateLimited += 1;
    await new Promise((done) => setTimeout(done, 400 * 2 ** attempt));
  }
  failures.failed += 1;
  return { decision: null, ms: null };
}

// The same turns are left undecided on every run with the same share.
function seeded(text) {
  let state =
    [...text].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619), 2166136261) >>>
    0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const UNKNOWN_SHARE = Number(flag("unknown-share", "0"));

// Every unit is decided in order with the decider's own earlier answers as its context, as the
// live coach would have them. Fragments of one turn share the turn's labels. Each unit gets the
// live coach's plan, with no voice ids, and the ask is prompted at most once a conversation.
function unitsOf(conversation, mode) {
  return conversation.turns.flatMap((turn, index) =>
    mode === "turns"
      ? [{ ...turn, turnIndex: index, text: turn.text }]
      : turn.fragments.map((text, at) => ({
          ...turn,
          turnIndex: index,
          text,
          last: at === turn.fragments.length - 1,
        })),
  );
}

async function runConversation(decider, scenario, conversation, mode) {
  const rows = [];
  const context = [];
  const roll = seeded(conversation.id);
  let prompted = false;
  for (const unit of unitsOf(conversation, mode)) {
    const shown = conversation.shown
      .filter((line) => line.afterTurn < unit.turnIndex)
      .map((line) => line.text);
    const input = {
      wearer: scenario.wearer,
      goal: scenario.goal,
      other: scenario.other,
      turns: [...context],
      latest: unit.text,
      shown: shown.slice(-3),
      ask: scenario.goal,
    };
    const { decision, ms } = await decideWithRetry(decider, input);
    const plan = planTurn(null, null, decision, !prompted);
    prompted ||= plan.type === "ask";
    rows.push({ conversation: conversation.id, ...unit, decision, ms, plan });
    const undecided = roll() < UNKNOWN_SHARE;
    context.push({
      speaker: undecided ? "unknown" : (decision?.speaker ?? "unknown"),
      text: unit.text,
    });
  }
  return rows;
}

async function runAll(set, conversations, mode, makeDecider, concurrency) {
  const queue = [...conversations];
  const rows = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      const decider = makeDecider();
      await decider.ready;
      while (queue.length > 0) {
        const conversation = queue.shift();
        rows.push(
          ...(await runConversation(
            decider,
            set.scenarios[conversation.scenario],
            conversation,
            mode,
          )),
        );
      }
    }),
  );
  return rows;
}

const confident = (row, min) => row.decision !== null && row.decision.speakerProbability >= min;

function speakerTable(rows) {
  const decided = rows.filter((row) => row.decision !== null);
  const right = decided.filter((row) => row.decision.speaker === row.speaker);
  console.log(
    `  speaker accuracy ${right.length}/${rows.length} = ${pct(right.length, rows.length)} (no decision ${rows.length - decided.length})`,
  );
  console.log("  confidence band   units   right");
  for (const [low, high] of BANDS) {
    const band = decided.filter(
      (row) => row.decision.speakerProbability >= low && row.decision.speakerProbability < high,
    );
    const ok = band.filter((row) => row.decision.speaker === row.speaker).length;
    console.log(
      `  ${low.toFixed(2)} to ${Math.min(high, 1).toFixed(2)}     ${String(band.length).padStart(5)}  ${pct(ok, band.length).padStart(6)}`,
    );
  }
  console.log("  minimum   decided   right of decided   wrong of all");
  for (const min of SPEAKER_MINS) {
    const kept = rows.filter((row) => confident(row, min));
    const ok = kept.filter((row) => row.decision.speaker === row.speaker).length;
    console.log(
      `  ${min.toFixed(2)}${min === DECIDER_SPEAKER_MIN ? "*" : " "}    ${pct(kept.length, rows.length).padStart(7)}   ${pct(ok, kept.length).padStart(16)}   ${String(kept.length - ok).padStart(12)}`,
    );
  }
}

// What the live coach does with a unit, with a line that recovers counted apart.
function action(row) {
  return row.plan.type === "line" && row.plan.risk ? "recover" : row.plan.type;
}

function needTable(rows, mode) {
  // A turn of theirs gets a line when any of its units does, since each is acted on.
  const byTurn = new Map();
  for (const row of rows) {
    const key = `${row.conversation}#${row.turnIndex}`;
    byTurn.set(key, [...(byTurn.get(key) ?? []), row]);
  }
  const turns = [...byTurn.values()];
  const theirs = turns.filter(
    (units) => units[0].speaker === "them" && units[0].kind !== undefined,
  );
  const needed = theirs.filter((units) => units[0].needsLine);
  const unneeded = theirs.filter((units) => !units[0].needsLine);
  const topNeed = (units) => Math.max(...units.map((row) => row.decision?.needsLine ?? 0));
  console.log(
    `  need a line, their ${theirs.length} judged turns (${needed.length} needed): threshold, recall, false alarms`,
  );
  for (const min of NEED_MINS) {
    const caught = needed.filter((units) => topNeed(units) >= min).length;
    const false_ = unneeded.filter((units) => topNeed(units) >= min).length;
    console.log(
      `  ${min.toFixed(2)}${min === DECIDER_NEED_MIN ? "*" : " "}  ${`${caught}/${needed.length}`.padStart(8)} ${pct(caught, needed.length).padStart(6)}   ${`${false_}/${unneeded.length}`.padStart(7)} ${pct(false_, unneeded.length).padStart(6)}`,
    );
  }
  const counts = (units) => units.map(action);
  const lined = (units) => counts(units).some((a) => a === "line" || a === "recover");
  const live = {
    neededLine: needed.filter(lined).length,
    unneededLine: unneeded.filter(lined).length,
    wearerLine: turns.filter((units) => units[0].speaker === "me" && lined(units)).length,
    wearerTurns: turns.filter((units) => units[0].speaker === "me").length,
  };
  const actions = rows.map(action);
  const tally = Object.fromEntries(
    ["wearer", "line", "recover", "ask", "quiet", "quiet_unsure", "fallback"].map((name) => [
      name,
      actions.filter((a) => a === name).length,
    ]),
  );
  console.log(
    `  live path at speaker ${DECIDER_SPEAKER_MIN}, need ${DECIDER_NEED_MIN}, and recover ${DECIDER_RISK_MIN}: ${mode} wearer ${tally.wearer}, line ${tally.line}, recover ${tally.recover}, ask now ${tally.ask}, quiet ${tally.quiet}, quiet unsure who ${tally.quiet_unsure}, fallback ${tally.fallback}`,
  );
  console.log(
    `  lines on needed turns ${live.neededLine}/${needed.length}, on unneeded turns ${live.unneededLine}/${unneeded.length}, on the wearer's turns ${live.wearerLine}/${live.wearerTurns}`,
  );
  // The kind of a turn of theirs is read from its most pressing unit.
  const kindOf = (units) =>
    [...units].sort((a, b) => (b.decision?.needsLine ?? 0) - (a.decision?.needsLine ?? 0))[0]
      .decision?.kind;
  const agree = theirs.filter((units) => kindOf(units) === units[0].kind).length;
  console.log(
    `  kind agrees with the judge ${agree}/${theirs.length} = ${pct(agree, theirs.length)}`,
  );
  console.log(`  judge \\ decider  ${TURN_KINDS.map((k) => k.slice(0, 9).padStart(10)).join("")}`);
  for (const judged of TURN_KINDS) {
    const row = TURN_KINDS.map(
      (kind) => theirs.filter((units) => units[0].kind === judged && kindOf(units) === kind).length,
    );
    console.log(`  ${judged.padEnd(15)} ${row.map((n) => String(n).padStart(10)).join("")}`);
  }
}

// How sure the decider is that the conversation turned against the wearer, by the judge's kind
// for their turns and on the wearer's own turns. The judge did not label this, so these are
// distributions, not accuracy.
function riskTable(rows) {
  const decided = rows.filter((row) => row.decision !== null);
  const groups = [
    ...TURN_KINDS.map((kind) => [
      `their ${kind}`,
      decided.filter((row) => row.speaker === "them" && row.kind === kind),
    ]),
    ["their unjudged", decided.filter((row) => row.speaker === "them" && row.kind === undefined)],
    ["wearer's", decided.filter((row) => row.speaker === "me")],
  ];
  const label = (low, high) => `${low.toFixed(1)}-${Math.min(high, 1).toFixed(1)}`;
  console.log(
    `  turned against the wearer, by the judge's kind: units per band, median, flagged on a line at ${DECIDER_RISK_MIN}`,
  );
  console.log(
    `  ${"".padEnd(17)}${RISK_BANDS.map(([low, high]) => label(low, high).padStart(9)).join("")}   median  flagged`,
  );
  for (const [name, group] of groups) {
    const scores = group.map((row) => row.decision.turnedAgainst);
    const bands = RISK_BANDS.map(
      ([low, high]) => scores.filter((score) => score >= low && score < high).length,
    );
    const sorted = [...scores].sort((a, b) => a - b);
    const median = sorted.length === 0 ? "-" : sorted[Math.floor(sorted.length / 2)].toFixed(2);
    const flagged = group.filter((row) => action(row) === "recover").length;
    console.log(
      `  ${name.padEnd(17)}${bands.map((n) => String(n).padStart(9)).join("")}   ${median.padStart(6)}  ${String(flagged).padStart(7)}`,
    );
  }
  console.log("  minimum   recover units (all lines)");
  for (const min of RISK_MINS) {
    const lines = decided.filter((row) => ["line", "recover"].includes(action(row)));
    const over = lines.filter((row) => row.decision.turnedAgainst >= min).length;
    console.log(
      `  ${min.toFixed(2)}${min === DECIDER_RISK_MIN ? "*" : " "}    ${String(over).padStart(5)} (${lines.length})`,
    );
  }
}

const askKey = (row) => {
  const [run, ...rest] = row.conversation.split("/");
  return `${run.slice(-1)}/${rest.join("/")}#${row.turnIndex + 1}`;
};

// Has the wearer made the ask, against the hand labels on the judge's closing turns, read from
// the last unit of each such turn; then where the live coach prompts the ask.
function askTable(rows) {
  const labelled = rows.filter(
    (row) => row.decision !== null && ASK_MADE[askKey(row)] !== undefined && row.last !== false,
  );
  const notMade = labelled.filter((row) => ASK_MADE[askKey(row)] === "no");
  const made = labelled.filter((row) => ASK_MADE[askKey(row)] === "yes");
  console.log(
    `  ask made, ${labelled.length} hand-labelled closes (${notMade.length} not made): maximum, not made caught, made flagged, agreement`,
  );
  for (const max of ASK_MAXES) {
    const caught = notMade.filter((row) => row.decision.askMade < max).length;
    const flagged = made.filter((row) => row.decision.askMade < max).length;
    const agree = caught + made.length - flagged;
    console.log(
      `  ${max.toFixed(2)}${max === DECIDER_ASK_MADE_MAX ? "*" : " "}  ${`${caught}/${notMade.length}`.padStart(7)}   ${`${flagged}/${made.length}`.padStart(7)}   ${pct(agree, labelled.length).padStart(6)}`,
    );
  }
  const scores = (group) =>
    group
      .map((row) => row.decision.askMade.toFixed(2))
      .sort()
      .join(" ");
  console.log(`  scores, not made: ${scores(notMade)}`);
  console.log(`  scores, made: ${scores(made)}`);
  const prompts = rows.filter((row) => row.plan.type === "ask");
  const where = (row) => {
    const label = ASK_MADE[askKey(row)];
    if (label !== undefined) return `close the wearer had ${label === "no" ? "not " : ""}asked by`;
    return row.speaker === "me" ? "the wearer's own turn" : `their ${row.kind ?? "unjudged"} turn`;
  };
  const counts = new Map();
  for (const row of prompts) counts.set(where(row), (counts.get(where(row)) ?? 0) + 1);
  console.log(
    `  the ask prompted in ${new Set(prompts.map((row) => row.conversation)).size} of ${new Set(rows.map((row) => row.conversation)).size} conversations: ${[...counts].map(([name, n]) => `${name} ${n}`).join(", ") || "none"}`,
  );
}

function report(rows, mode) {
  console.log(`\n== ${mode === "turns" ? "whole turns" : "fragments"}: ${rows.length} units`);
  speakerTable(rows);
  needTable(rows, mode);
  riskTable(rows);
  askTable(rows);
  const ms = rows.flatMap((row) => (row.ms === null ? [] : [row.ms]));
  console.log(
    `  latency ms: median ${percentile(ms, 0.5)}, 90th ${percentile(ms, 0.9)}, 99th ${percentile(ms, 0.99)}, worst ${percentile(ms, 1)}`,
  );
}

// Their turns where the decider's need or kind differs from the judge's, for reading by hand.
function printDisagreements(rows, set, count) {
  const theirs = rows.filter((row) => row.speaker === "them" && row.kind !== undefined);
  const differ = theirs.filter(
    (row) => row.decision !== null && row.decision.needsLine >= DECIDER_NEED_MIN !== row.needsLine,
  );
  console.log(
    `\n== ${differ.length} need disagreements; the first ${count}, one per conversation first`,
  );
  const firsts = differ.filter(
    (row, at) => differ.findIndex((other) => other.conversation === row.conversation) === at,
  );
  const picked = [...new Set([...firsts, ...differ])].slice(0, count);
  for (const row of picked) {
    const conversation = set.conversations.find((c) => c.id === row.conversation);
    const before = conversation.turns[row.turnIndex - 1];
    console.log(
      `\n[${row.conversation} turn ${row.turnIndex + 1}] judge: ${row.kind}, needed ${row.needsLine}; decider: ${row.decision.kind}, need ${row.decision.needsLine.toFixed(2)}`,
    );
    if (before !== undefined) console.log(`  before (${before.speaker}): ${before.text}`);
    console.log(`  them: ${row.text}`);
  }
}

// Their turns that would get a line, highest turnedAgainst first, then those nearest the
// minimum, each with the turn before it, for reading by hand.
function printRisky(rows, set, count) {
  const lines = rows.filter(
    (row) => row.speaker === "them" && ["line", "recover"].includes(action(row)),
  );
  const top = [...lines].sort((a, b) => b.decision.turnedAgainst - a.decision.turnedAgainst);
  const near = [...lines]
    .sort(
      (a, b) =>
        Math.abs(a.decision.turnedAgainst - DECIDER_RISK_MIN) -
        Math.abs(b.decision.turnedAgainst - DECIDER_RISK_MIN),
    )
    .filter((row) => !top.slice(0, count).includes(row));
  for (const [title, picked] of [
    [`the ${count} highest`, top.slice(0, count)],
    [`the ${count} nearest ${DECIDER_RISK_MIN} after those`, near.slice(0, count)],
  ]) {
    console.log(
      `\n== turned against the wearer, ${title}, of ${lines.length} turns of theirs with a line`,
    );
    for (const row of picked) {
      const conversation = set.conversations.find((c) => c.id === row.conversation);
      const before = conversation.turns[row.turnIndex - 1];
      console.log(
        `\n[${row.conversation} turn ${row.turnIndex + 1}] against ${row.decision.turnedAgainst.toFixed(3)}; judge: ${row.kind ?? "unjudged"}; decider: ${row.decision.kind}, need ${row.decision.needsLine.toFixed(2)}`,
      );
      if (before !== undefined) console.log(`  before (${before.speaker}): ${before.text}`);
      console.log(`  them: ${row.text}`);
    }
  }
}

async function evaluate() {
  const rootEnvFile = resolve(RELAY_DIR, "../../.env");
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
  const parsed = parseConfig(process.env);
  if (!parsed.ok) {
    for (const problem of parsed.problems) console.error(`decider eval: config: ${problem}`);
    process.exit(2);
  }
  const { decision } = parsed.config;
  const adapter = flag("adapter", decision === null ? "fake" : "microsoft");
  if (adapter === "microsoft" && decision === null) {
    console.error(
      "decider eval: the microsoft adapter needs DECISION_BASE_URL, DECISION_API_KEY, and DECISION_MODEL in the repository root .env.",
    );
    process.exit(2);
  }
  const wordingName = flag("wording", "current");
  const wording = WORDINGS[wordingName];
  if (wording === undefined) {
    console.error(
      `decider eval: no wording "${wordingName}"; try ${Object.keys(WORDINGS).join(", ")}`,
    );
    process.exit(2);
  }
  const half = flag("set", "tuning");
  const set = JSON.parse(readFileSync(SET_FILE, "utf8"));
  const limit = Number(flag("limit", "0"));
  const chosen = set.conversations.filter((c) => c.half === half);
  const conversations = limit > 0 ? chosen.slice(0, limit) : chosen;
  const concurrency = Number(flag("concurrency", "4"));
  const mode = flag("mode", "both");
  console.log(
    `decider eval: ${adapter}${adapter === "microsoft" ? ` (${decision.model})` : ""}, wording ${wordingName}, ${half} half, ${conversations.length} conversations, concurrency ${concurrency}, earlier turns left undecided ${UNKNOWN_SHARE}; minimums speaker ${DECIDER_SPEAKER_MIN}, need ${DECIDER_NEED_MIN}, recover ${DECIDER_RISK_MIN} (marked *)`,
  );
  const warn = console.warn;
  console.warn = (line) => {
    const reason = String(line).replace(/^.*failed: /, "");
    failures.reasons.set(reason, (failures.reasons.get(reason) ?? 0) + 1);
  };
  const makeDecider = () => deciderFor(adapter, wording, decision);
  const all = {};
  for (const each of mode === "both" ? ["turns", "fragments"] : [mode]) {
    const started = performance.now();
    all[each] = await runAll(set, conversations, each, makeDecider, concurrency);
    report(all[each], each);
    console.log(`  wall ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
  console.warn = warn;
  console.log(
    `\nrate limited ${failures.rateLimited} times; ${failures.failed} units got no decision after retries`,
  );
  for (const [reason, count] of failures.reasons)
    console.log(`  adapter warned ${count} times: ${reason}`);
  const disagreements = Number(flag("disagreements", "0"));
  if (disagreements > 0 && all.turns !== undefined)
    printDisagreements(all.turns, set, disagreements);
  const risky = Number(flag("risky", "0"));
  if (risky > 0 && all.turns !== undefined) printRisky(all.turns, set, risky);
  const out = flag("out", null);
  if (out !== null) writeFileSync(out, JSON.stringify(all));
}

// The conversation of each scenario whose turns of the other person are labelled for matching.
const matchConversationOf = (set, scenario) =>
  set.conversations.find((c) => c.id.endsWith(`-a/${scenario}/follows`));

function loadConfig() {
  const rootEnvFile = resolve(RELAY_DIR, "../../.env");
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
  const parsed = parseConfig(process.env);
  if (!parsed.ok) {
    for (const problem of parsed.problems) console.error(`decider eval: config: ${problem}`);
    process.exit(2);
  }
  return parsed.config;
}

function fellBack() {
  throw new Error("fell back to the rules");
}

// Prepared answers for every scenario, written by the relay's own answers writer from a brief
// input built from the scenario: the wearer's profile, the goal, and the person with their role.
// The answers are kept as the relay keeps them for the lens. Every turn label starts unset, to be
// filled in by hand before any matcher runs.
async function prepare() {
  const file = resolve(flag("match-set", MATCH_SET_FILE));
  if (existsSync(file)) {
    console.error(
      `decider eval: ${file} holds hand labels; move it away first to write a new set.`,
    );
    process.exit(2);
  }
  const { anthropic } = loadConfig();
  if (anthropic === null) {
    console.error("decider eval: --prepare needs ANTHROPIC_API_KEY in the repository root .env.");
    process.exit(2);
  }
  const llm = createClaudeLlm({
    client: new Anthropic({
      apiKey: anthropic.apiKey,
      maxRetries: 2,
      ...(anthropic.baseUrl === null ? {} : { baseURL: anthropic.baseUrl }),
    }),
    model: anthropic.model,
    briefModel: anthropic.briefModel,
    fallback: { routeIntent: fellBack, planFollowUp: fellBack, writeBrief: fellBack },
  });
  const set = JSON.parse(readFileSync(SET_FILE, "utf8"));
  const today = new Date().toISOString().slice(0, 10);
  const scenarios = {};
  const ids = Object.keys(set.scenarios).sort();
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length > 0) {
        const id = queue.shift();
        const scenario = set.scenarios[id];
        const { name, role, company } = scenario.other;
        const written = await llm.prepareAnswers({
          person: name,
          company,
          goal: scenario.goal,
          today,
          profile: scenario.wearer,
          playbook: [],
          record: null,
          personFinding: {
            headline: `${role} at ${company}`,
            finding: {
              title: `${name}, ${role} at ${company}`,
              url: `https://scenario.invalid/${id}`,
              text: `${name} is ${role} at ${company}.`,
              label: "scenario",
            },
          },
          posts: [],
          web: [],
          social: [],
        });
        const prepared = keepIfAsked(written, { opener: "", ask: "" });
        const conversation = matchConversationOf(set, id);
        scenarios[id] = {
          half: id.endsWith("-1") ? "tuning" : "holdout",
          conversation: conversation.id,
          prepared,
          labels: Object.fromEntries(
            conversation.turns.flatMap((turn, index) =>
              turn.speaker === "them" ? [[String(index + 1), "?"]] : [],
            ),
          ),
        };
        console.log(`${id}: ${prepared.length} prepared answers`);
      }
    }),
  );
  const out = {
    source: `prepared answers by ${anthropic.briefModel} through prepareAnswers on ${today}; each scenario's labelled conversation is run a, policy follows; labels give, for each one-based turn of the other person, the one-based prepared question it asks, or 0 for none, or a list when the turn asks two of them; labelled by hand before any matcher runs`,
    scenarios: Object.fromEntries(ids.map((id) => [id, scenarios[id]])),
  };
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`decider eval: wrote ${file}`);
}

// Wordings tried for the match request, on the tuning half.
const MATCH_FIRST = {
  labels: DECISION_WORDING.labels,
  contextTurns: 4,
  instructions:
    "Before this conversation the wearer prepared answers to questions the other person might ask. Which of the prepared questions does latest_turn ask, in any words?",
  optionName: "question_{n}",
  description: "{question}",
  none: { name: "none", description: "latest_turn asks none of the prepared questions" },
};

const MATCH_STRICT = {
  ...MATCH_FIRST,
  instructions: `${MATCH_FIRST.instructions} A follow-up on details the wearer already gave, or another question on the same topic, asks none of them.`,
  none: {
    name: "none",
    description:
      "latest_turn asks something else: a follow-up on what the wearer already said, a different question on the same topic, or no question",
  },
};

const MATCH_SAME_THING = {
  ...MATCH_FIRST,
  instructions:
    "Before this conversation the wearer prepared answers to questions the other person might ask. Does latest_turn ask the same thing as one of the prepared questions, in other words, so that its prepared answer replies to it?",
};

const MATCH_NONE_FOLLOW_UP = {
  ...MATCH_FIRST,
  none: {
    name: "none",
    description:
      "latest_turn asks none of the prepared questions, or follows up on an answer the wearer already gave",
  },
};

const MATCH_WORDINGS = {
  first: MATCH_FIRST,
  "none-follow-up": MATCH_NONE_FOLLOW_UP,
  "same-thing-follow-up": { ...MATCH_SAME_THING, none: MATCH_NONE_FOLLOW_UP.none },
  strict: MATCH_STRICT,
  "same-thing": MATCH_SAME_THING,
  "no-context": { ...MATCH_FIRST, contextTurns: 0 },
  "long-context": { ...MATCH_FIRST, contextTurns: 8 },
  "questions-only": { ...MATCH_WORDING, description: "{question}" },
  current: MATCH_WORDING,
};

const MATCH_MINS = [0.5, 0.6, 0.7, 0.8, 0.9];

const labelList = (label) => (Array.isArray(label) ? label : label === 0 ? [] : [label]);

// --bank n pads each scenario's labelled questions with questions other scenarios prepared, up to
// n options, and shuffles them, the same way on every run. A question another scenario prepared is
// taken to be asked by none of this scenario's turns, so the hand labels still hold.
function bankOf(id, matchSet, size) {
  const own = matchSet.scenarios[id].prepared;
  if (size <= own.length) return { prepared: own, place: own.map((_, at) => at + 1) };
  const random = seeded(id);
  const others = Object.entries(matchSet.scenarios)
    .filter(([other]) => other !== id)
    .flatMap(([, scenario]) => scenario.prepared)
    .map((item) => ({ item, key: random() }))
    .sort((a, b) => a.key - b.key)
    .slice(0, size - own.length)
    .map(({ item }) => ({ item, own: null }));
  const options = [...own.map((item, at) => ({ item, own: at + 1 })), ...others]
    .map((option) => ({ ...option, key: random() }))
    .sort((a, b) => a.key - b.key);
  return {
    prepared: options.map((option) => option.item),
    place: own.map((_, at) => options.findIndex((option) => option.own === at + 1) + 1),
  };
}

// The matcher on every labelled turn of the other person: its best prepared question and how
// sure it is, against the hand label.
async function matchHalf(decision, wording, half, set, matchSet, bank) {
  const jobs = Object.entries(matchSet.scenarios)
    .filter(([, scenario]) => scenario.half === half)
    .flatMap(([id, scenario]) => {
      const conversation = set.conversations.find((c) => c.id === scenario.conversation);
      const { prepared, place } = bankOf(id, matchSet, bank);
      return Object.entries(scenario.labels).map(([turn, label]) => {
        const index = Number(turn) - 1;
        return {
          id,
          turn: Number(turn),
          kind: conversation.turns[index].kind,
          label: labelList(label).map((own) => place[own - 1]),
          questions: prepared.map((item) => item.question),
          input: {
            turns: conversation.turns
              .slice(0, index)
              .map(({ speaker, text }) => ({ speaker, text })),
            latest: conversation.turns[index].text,
            prepared,
          },
        };
      });
    });
  const rows = [];
  const queue = [...jobs];
  // Each worker opens its own connection first, as the live coach does.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const kept = createKeptAliveFetch();
      let last = { status: 0, ms: 0 };
      const fetchImpl = async (url, init) => {
        const started = performance.now();
        const response = await kept(url, init);
        last = { status: response.status, ms: performance.now() - started };
        return response;
      };
      const matcher = createMicrosoftDecider({ ...decision, fetchImpl, matchWording: wording });
      await kept(decision.baseUrl, { method: "GET" })
        .then((response) => response.arrayBuffer())
        .catch(() => undefined);
      while (queue.length > 0) {
        const job = queue.shift();
        let match = null;
        let ms = null;
        for (let attempt = 0; attempt <= RETRIES; attempt++) {
          match = await matcher.match(job.input);
          if (match !== null) {
            ms = last.ms;
            break;
          }
          if (last.status !== 429) break;
          failures.rateLimited += 1;
          await new Promise((done) => setTimeout(done, 400 * 2 ** attempt));
        }
        if (match === null) failures.failed += 1;
        const probabilities = match?.probabilities ?? [];
        const best = Math.max(0, ...probabilities);
        rows.push({ ...job, probabilities, best, pick: probabilities.indexOf(best) + 1, ms });
      }
    }),
  );
  return rows.sort((a, b) => a.id.localeCompare(b.id) || a.turn - b.turn);
}

function matchReport(rows, half, set, matchSet, verbose) {
  const asking = rows.filter((row) => row.kind === "question" || row.kind === "objection");
  const predicted = (group) => group.filter((row) => row.label.length > 0).length;
  console.log(
    `\n== ${half} half: ${rows.length} turns of the other person in ${new Set(rows.map((row) => row.id)).size} conversations`,
  );
  console.log(
    `  asked a prepared question, by the hand labels: ${predicted(asking)}/${asking.length} question and objection turns = ${pct(predicted(asking), asking.length)}; ${predicted(rows)}/${rows.length} of all their turns`,
  );
  // Live, each prepared answer is sent once a conversation, so a later match of a question
  // already answered sends nothing.
  const acted = (min) => {
    const used = new Set();
    return rows.filter((row) => {
      if (row.best < min || used.has(`${row.id}#${row.pick}`)) return false;
      used.add(`${row.id}#${row.pick}`);
      return true;
    });
  };
  const score = (made) => {
    const right = made.filter((row) => row.label.includes(row.pick)).length;
    return `${String(made.length).padStart(7)}   ${`${right}/${made.length}`.padStart(5)} ${pct(right, made.length).padStart(6)}   ${`${right}/${predicted(rows)}`.padStart(5)} ${pct(right, predicted(rows)).padStart(6)}`;
  };
  console.log(
    "  minimum   matches   precision   recall    | answers sent once each: sent   precision   recall",
  );
  for (const min of MATCH_MINS) {
    console.log(
      `  ${min.toFixed(2)}${min === DECIDER_MATCH_MIN ? "*" : " "}  ${score(rows.filter((row) => row.best >= min))}    | ${score(acted(min))}`,
    );
  }
  const ms = rows.flatMap((row) => (row.ms === null ? [] : [row.ms]));
  console.log(
    `  latency ms: median ${percentile(ms, 0.5)}, 90th ${percentile(ms, 0.9)}, worst ${percentile(ms, 1)}`,
  );
  if (!verbose) return;
  // Every labelled turn, and every turn the matcher gave a question at least half its weight.
  for (const row of rows) {
    if (row.label.length === 0 && row.best < 0.5) continue;
    const conversation = set.conversations.find(
      (c) => c.id === matchSet.scenarios[row.id].conversation,
    );
    console.log(
      `\n[${row.id} turn ${row.turn}] label ${row.label.join(",") || "none"}; matcher question ${row.pick} at ${row.best.toFixed(3)}`,
    );
    for (const [at, question] of row.questions.entries()) console.log(`  Q${at + 1}: ${question}`);
    console.log(`  them: ${conversation.turns[row.turn - 1].text}`);
  }
}

async function matchEval() {
  const { decision } = loadConfig();
  if (decision === null) {
    console.error("decider eval: --match needs DECISION_* in the repository root .env.");
    process.exit(2);
  }
  const wordingName = flag("wording", "current");
  const wording = MATCH_WORDINGS[wordingName];
  if (wording === undefined) {
    console.error(
      `decider eval: no match wording "${wordingName}"; try ${Object.keys(MATCH_WORDINGS).join(", ")}`,
    );
    process.exit(2);
  }
  const set = JSON.parse(readFileSync(SET_FILE, "utf8"));
  const matchSet = JSON.parse(readFileSync(resolve(flag("match-set", MATCH_SET_FILE)), "utf8"));
  const bank = Number(flag("bank", "0"));
  const halves = flag("set", "tuning") === "both" ? ["tuning", "holdout"] : [flag("set", "tuning")];
  console.log(
    `decider eval --match: ${decision.model}, match wording ${wordingName}, the relay acts at ${DECIDER_MATCH_MIN} (marked *)${bank > 0 ? `, ${bank} options with questions from other scenarios` : ""}`,
  );
  const warn = console.warn;
  console.warn = (line) => {
    const reason = String(line).replace(/^.*failed: /, "");
    failures.reasons.set(reason, (failures.reasons.get(reason) ?? 0) + 1);
  };
  const all = {};
  for (const half of halves) {
    all[half] = await matchHalf(decision, wording, half, set, matchSet, bank);
    matchReport(all[half], half, set, matchSet, args.includes("--verbose"));
  }
  console.warn = warn;
  console.log(
    `\nrate limited ${failures.rateLimited} times; ${failures.failed} turns got no match after retries`,
  );
  for (const [reason, count] of failures.reasons)
    console.log(`  adapter warned ${count} times: ${reason}`);
  const out = flag("out", null);
  if (out !== null) writeFileSync(out, JSON.stringify(all));
}

if (args.includes("--build")) {
  const at = args.indexOf("--build");
  build(args[at + 1], args.slice(at + 2));
} else if (args.includes("--prepare")) {
  await prepare();
} else if (args.includes("--match")) {
  await matchEval();
} else {
  await evaluate();
}
