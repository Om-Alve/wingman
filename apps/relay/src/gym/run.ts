import type { Brief, Speaker } from "@backchannel/shared";
import { type BriefInput, writeBriefByRules } from "../briefs/draft";
import { coverageOf, sourcesOf } from "../briefs/service";
import type { LiveConfig } from "../config";
import type { TurnPlan } from "../live/decider";
import type { NoLine } from "../live/lens";
import type { CueDraft } from "../ports/cue";
import type { DeciderPort, TurnDecision } from "../ports/decider";
import type { Fetch } from "../ports/fetch";
import type { LlmPort } from "../ports/llm";
import type { Finding, PersonFinding, WearerProfile } from "../ports/research";
import { sentences as splitSentences } from "../text";
import { openerDraft, startCoach } from "./coach";
import {
  applyNoise,
  MAX_TURNS,
  type NoiseLevel,
  noiseLevelOf,
  replyDelayMs,
  type SpeakerCondition,
  STEER_GRACE_MS,
  STT_DELAY_MS,
  speakerConditionOf,
  voiceId,
  type Who,
} from "./conditions";
import type { CallCounter } from "./models";
import type { CounterpartLine, Policy, SpokenTurn } from "./people";
import { seeded } from "./random";
import type { Scenario } from "./scenario";
import type { CueAsk } from "./tracking";

export type Degrade = "none" | "no_cues" | "late_3s" | "always_restate";

export const DEGRADES: readonly Degrade[] = ["none", "no_cues", "late_3s", "always_restate"];

export type DeciderMode = "on" | "off";

export const DECIDER_MODES: readonly DeciderMode[] = ["on", "off"];

// One answer of the decision model, about the turn it read.
export type DecisionRecord = {
  turn: number | null;
  askedAtMs: number;
  answeredAtMs: number | null;
  // Null when the model gave no decision: a timeout, an error, or an unreadable answer.
  decision: TurnDecision | null;
  // What the coach did with the answer, read from the heard message it sent while handling it.
  // Null when the answer came after the conversation ended.
  plan: TurnPlan["type"] | null;
  // The matcher's answer about the same turn: the likeliest prepared question by its place in
  // the bank, its probability, and the probability of none. Absent when the matcher was not
  // asked, and null when it gave no answer.
  match?: { index: number; probability: number; none: number | null } | null;
};

// A turn whose wait on the lens a no_cue ended, with the coach's reason. One message can end the
// waits of several turns.
export type NoCueRecord = { atMs: number; turn: number | null; why: NoLine | null };

export type TurnRecord = {
  index: number;
  speaker: Who;
  text: string;
  // The sentences as the coach received them, after recognition noise.
  heard: string[];
  voiceId: number;
  startedAtMs: number;
  endedAtMs: number;
  // From the last final heard message for the turn; null when the coach never heard it.
  decidedSpeaker: Speaker | null;
  // Counterpart turns: how long the wearer waits before replying.
  replyDelayMs: number | null;
  // Wearer turns: the cue on the lens in time for this reply, and whether the wearer used it.
  shownCueId: string | null;
  usedCue: boolean;
};

export type CueRecord = {
  id: string;
  kind: CueDraft["kind"];
  text: string;
  // The turn whose cue request produced this cue, read from the request the coach made.
  followsTurn: number | null;
  coachTurn: number | null;
  askedAtMs: number | null;
  answeredAtMs: number | null;
  // When the cue reached the lens, after any hold by the coach or delay by a degrade.
  receivedAtMs: number;
  // From the end of the turn it followed to receivedAtMs, plus recognition time.
  latencyMs: number | null;
  inTime: boolean;
  // A prepared answer of the brief, sent without a cue request. It follows the newest turn of
  // theirs that had finished when it reached the lens.
  prepared: boolean;
  // The brief's opener, which the lens holds until the wearer has spoken while no cue is on it.
  // It is the line for a turn of theirs that no cue reached before the wearer's first reply.
  opener?: true;
};

export type EndReason = "counterpart_ended" | "max_turns" | "wall_time";

// closed: simulated people talk with the coach. replay: a frozen conversation plays to it. lab:
// the cue writer alone is asked about a frozen conversation, with no clock.
export type Mode = "closed" | "replay" | "lab";

export const MODES: readonly Mode[] = ["closed", "replay", "lab"];

export type ConversationRecord = {
  scenarioId: string;
  mode: Mode;
  // Replay and the lab play the frozen wearer, who never saw a cue.
  policy: Policy | "frozen";
  // Replay only: whether turns of two or more sentences reached the coach in two pieces.
  split: boolean;
  degrade: Degrade;
  speakerCondition: SpeakerCondition;
  noiseLevel: NoiseLevel;
  turns: TurnRecord[];
  cues: CueRecord[];
  endReason: EndReason;
  wallMs: number;
  // Every cue request the coach made, with what came back and whether the coach sent or
  // dropped it.
  asks: Array<CueAsk & { followsTurn: number | null }>;
  decisions: DecisionRecord[];
  noCues: NoCueRecord[];
  // One entry per failed cue request, such as "HTTP 429", and per cue, drop, or heard message
  // the gym could not place.
  cueErrors: string[];
};

export type People = {
  counterpart(scenario: Scenario, spoken: readonly SpokenTurn[]): Promise<CounterpartLine>;
  wearer(scenario: Scenario, spoken: readonly SpokenTurn[], cue: CueDraft | null): Promise<string>;
};

export type RunDeps = {
  people: People;
  // The real cue model, given a fetch that lets the gym count failed requests.
  makeCue(fetchImpl: Fetch): Pick<LlmPort, "cue" | "warmCue">;
  // Null runs the coach without a decision model, as the relay runs when DECISION_* is unset.
  makeDecider: (() => DeciderPort) | null;
  live: LiveConfig;
  calls: CallCounter;
  nowMs(): number;
};

export const WALL_LIMIT_MS = 3 * 60_000;
// A brisk conversational pace. Each sentence's final result arrives when it has been spoken.
export const WORDS_PER_SECOND = 3;
const TURN_GAP_MS = 500;
export const FINAL_SETTLE_MS = 3_000;

const TODAY = "2026-11-26";
const GOAL_LEAD = /^(?:i want|i'd like|i would like|i need|my goal is)(?:\s+to\b)?\s*/i;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function findingOf(scenario: Scenario, index: number): Finding {
  const finding = scenario.counterpart.findings[index];
  if (finding === undefined) throw new Error(`no finding ${index}`);
  return {
    title: `${scenario.counterpart.name} - ${finding.label}`,
    url: `https://research.example/${scenario.id}/${index + 1}`,
    text: finding.text,
    label: finding.label,
  };
}

// The goal as the wearer would give it to the product, which hears "get an internship", not a
// line addressed to the other person: "I want you to join us" becomes "get Ana to join us".
export function goalFor(scenario: Scenario): string {
  const name = scenario.counterpart.name.split(/\s+/)[0] ?? scenario.counterpart.name;
  return scenario.goal
    .replace(GOAL_LEAD, "")
    .replace(/[.]$/, "")
    .replace(/^you\s+to\s+/i, `get ${name} to `)
    .replace(/^your\s+/i, `get ${name}'s `);
}

// What the product would give its brief writers: the scenario's findings stand in for research,
// sorted the way the adapters return them: the profile, then posts, then web pages.
export function briefInputFor(scenario: Scenario): BriefInput {
  const findings = scenario.counterpart.findings.map((_, index) => findingOf(scenario, index));
  const profileFinding = findings.find((finding) => /linkedin profile/i.test(finding.label));
  const personFinding: PersonFinding | null =
    profileFinding === undefined
      ? null
      : { headline: scenario.counterpart.headline, finding: profileFinding };
  const rest = findings.filter((finding) => finding !== profileFinding);
  const posts = rest.filter((finding) => /^(?:linkedin|x)\b/i.test(finding.label));
  const web = rest.filter((finding) => !posts.includes(finding));
  return {
    person: scenario.counterpart.name,
    company: scenario.counterpart.company,
    goal: goalFor(scenario),
    today: TODAY,
    profile: wearerOf(scenario),
    playbook: [],
    record: null,
    personFinding,
    posts,
    web,
    social: [],
  };
}

export function wearerOf(scenario: Scenario): WearerProfile {
  return { name: scenario.wearer.name, summary: scenario.wearer.profile };
}

// A brief from a draft, as the brief service assembles it.
export function assembleBrief(
  scenario: Scenario,
  input: BriefInput,
  draft: Pick<
    Brief,
    "person" | "hooks" | "history" | "angle" | "opener" | "ask" | "avoid" | "lessons"
  >,
): Brief {
  const { personFinding, posts, web } = input;
  return {
    ...draft,
    id: `brief-${scenario.id}`,
    person: { ...draft.person, role: scenario.counterpart.role },
    goal: input.goal,
    sources: sourcesOf(personFinding, [...posts, ...web]),
    coverage: coverageOf({
      person: personFinding !== null,
      postsAndSocial: posts.length,
      web: web.length,
    }),
    createdAt: `${TODAY}T09:00:00.000Z`,
  };
}

// The brief the rules write, with no prepared answers: the gym's brief before real briefs.
export function briefFor(scenario: Scenario): { brief: Brief; wearer: WearerProfile } {
  const input = briefInputFor(scenario);
  return {
    wearer: wearerOf(scenario),
    brief: assembleBrief(scenario, input, writeBriefByRules(input)),
  };
}

export function restatement(scenario: Scenario): string {
  const firstLine =
    scenario.wearer.profile
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.split(/\s+/).length > 4) ?? "";
  const [sentence = ""] = splitSentences(firstLine);
  const line = `I'm ${scenario.wearer.name}. ${sentence}`;
  return line.length <= 140 ? line : `${line.slice(0, line.lastIndexOf(" ", 137))}...`;
}

const other = (who: Who): Who => (who === "wearer" ? "counterpart" : "wearer");

// The last cue to arrive since the wearer last spoke and in time for this reply.
export function shownCue(
  cues: readonly CueRecord[],
  sinceMs: number,
  deadlineMs: number,
): CueRecord | null {
  const candidates = cues.filter(
    (cue) => cue.receivedAtMs > sinceMs && cue.receivedAtMs <= deadlineMs,
  );
  return candidates.at(-1) ?? null;
}

// When the wearer starts to reply to a turn of theirs, as the score counts it.
export function deadlineOf(turn: Pick<TurnRecord, "endedAtMs" | "replyDelayMs">): number {
  return turn.endedAtMs + (turn.replyDelayMs ?? 0) + STEER_GRACE_MS - STT_DELAY_MS;
}

export async function runConversation(
  deps: RunDeps,
  scenario: Scenario,
  policy: Policy,
  degrade: Degrade,
  brief: Brief = briefFor(scenario).brief,
): Promise<ConversationRecord> {
  const started = deps.nowMs();
  const now = () => deps.nowMs() - started;
  const speakerCondition = speakerConditionOf(scenario.id);
  const noiseLevel = noiseLevelOf(scenario.id);
  const noiseRandom = seeded(`noise:${scenario.id}`);
  const delayRandom = seeded(`delay:${scenario.id}`);
  const mixedRandom = seeded(`mixed:${scenario.id}`);
  const opener: Who = scenario.hidden.opensWith;
  const coach = await startCoach({
    deps,
    scenarioId: scenario.id,
    brief,
    wearer: wearerOf(scenario),
    degrade,
    restatement: restatement(scenario),
    now,
  });
  const { turns, cues } = coach;

  // Every sentence but the last is fed only when recognition kept some of it. The last always
  // is, so the coach sees the turn end, and the next turn starts a new coach turn.
  async function speak(index: number, speaker: Who, text: string, delay: number | null) {
    const sentences = splitSentences(text);
    const spoken = sentences.length === 0 ? [text] : sentences;
    const id = voiceId(speakerCondition, index, speaker, opener);
    const turn = coach.open({ index, speaker, text, voiceId: id, replyDelayMs: delay });
    for (const [position, sentence] of spoken.entries()) {
      const words = sentence.split(/\s+/).length;
      await sleep((words / WORDS_PER_SECOND) * 1000);
      const said = applyNoise(sentence, noiseLevel, noiseRandom);
      const last = position === spoken.length - 1;
      if (said === "" && !last) continue;
      coach.hear(turn, said, last, last);
    }
    return turn;
  }

  async function converse(): Promise<EndReason> {
    const spoken: SpokenTurn[] = [];
    let pending: Promise<{ line: string; ended: boolean }> | null = null;
    let reason: EndReason = "max_turns";
    for (let index = 0; index < MAX_TURNS; index++) {
      if (now() >= WALL_LIMIT_MS) {
        reason = "wall_time";
        break;
      }
      const speaker = index % 2 === 0 ? opener : other(opener);
      if (speaker === "counterpart") {
        const next = await (pending ?? deps.people.counterpart(scenario, spoken));
        pending = null;
        const previous = turns.at(-1);
        if (previous !== undefined) await sleep(previous.endedAtMs + TURN_GAP_MS - now());
        spoken.push({ speaker, text: next.line });
        const turn = await speak(index, speaker, next.line, replyDelayMs(delayRandom));
        if (next.ended) {
          await sleep(deadlineOf(turn) - now());
          return "counterpart_ended";
        }
        continue;
      }
      const asked = turns.at(-1);
      const firstWords = !turns.some((turn) => turn.speaker === "wearer");
      let shown: CueRecord | null = null;
      if (asked !== undefined) {
        await sleep(deadlineOf(asked) - now());
        const since = turns.at(-2)?.endedAtMs ?? 0;
        shown =
          shownCue(cues, since, deadlineOf(asked)) ??
          (firstWords ? coach.opener(asked, deadlineOf(asked)) : null);
      }
      // A wearer who speaks first has the opener on the lens too, as no turn's cue.
      const onLens: CueDraft | null =
        shown ?? (asked === undefined && brief.opener !== "" ? openerDraft(brief) : null);
      const coin = mixedRandom();
      const use = onLens !== null && (policy === "follows" || (policy === "mixed" && coin < 0.5));
      const line = await deps.people.wearer(
        scenario,
        spoken,
        use && onLens !== null ? { kind: onLens.kind, text: onLens.text } : null,
      );
      spoken.push({ speaker, text: line });
      pending = deps.people.counterpart(scenario, [...spoken]);
      pending.catch(() => undefined);
      const turn = await speak(index, speaker, line, null);
      turn.shownCueId = policy === "ignores" ? null : (shown?.id ?? null);
      turn.usedCue = use;
    }
    // The coach still answers the last turn, so its cue, if any, reaches the lens first.
    const last = turns.at(-1);
    if (last !== undefined) await sleep(last.endedAtMs + FINAL_SETTLE_MS - now());
    return reason;
  }

  const endReason = await converse().catch((error: unknown) => {
    coach.finish();
    throw error;
  });
  const record = coach.finish();
  return {
    scenarioId: scenario.id,
    mode: "closed",
    policy,
    split: false,
    degrade,
    speakerCondition,
    noiseLevel,
    ...record,
    endReason,
    wallMs: Math.round(now()),
  };
}
