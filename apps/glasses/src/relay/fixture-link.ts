import {
  type ActionPlan,
  type Brief,
  type ClientMessage,
  type ConversationSummary,
  type Cue,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fixtureRadar,
  type IfAsked,
  RECENT_CONVERSATIONS_MAX,
  type ResearchStatus,
  type ResearchStep,
  type ServerMessage,
  STAGED_BRIEFS_MAX,
  type StagedBrief,
  stagedBrief,
} from "@backchannel/shared";
import type { RelayLink } from "./link";

// Each audio_stop stands in for the next utterance, so a scripted walk is deterministic.
export const FIXTURE_AUDIO_SCRIPT = [
  "Elena from TonX",
  "Tim Cook from Apple, I want an internship",
] as const;

const GOAL_CLAUSE = /\b(?:i want|i['\u2019]d like|i need|my goal is|help me|prepare me)\b/i;
// Without a goal, only "<name> from <company>" or a capitalized name of up to three words names
// a person, so stray speech is not taken for one.
const NAMED_PERSON = /^\s*((?:\p{Lu}[\p{L}'.-]*\s*){1,3}?)(?:\s+from\s+(.+?))?[\s.!?]*$/u;

type BriefRequest = { name: string; company: string; goal: string };

const SOURCE_STEPS = [
  "profile",
  "playbook",
  "people",
  "posts",
  "web",
  "x",
] as const satisfies readonly ResearchStep[];

export type SourceStep = (typeof SOURCE_STEPS)[number];

const DONE_DETAILS: Record<SourceStep, string> = {
  profile: "Skills, resume, 3 projects",
  playbook: "1 lesson",
  people: "Profile found",
  posts: "4 posts this month",
  web: "3 articles",
  x: "12 recent posts",
};

// `live` replies belong to the scripted conversation, which live_stop cuts short. They arrive
// at their own time on the script's clock, not one delay apart.
type Reply = { message: ServerMessage; afterMs: number; live?: true };

// A cue comes with the decided speaker, or late, once the next line has started, like a cue the
// relay held back because the previous one was too recent. A line of theirs with no cue gets a
// no_cue with its decided speaker, as the relay says when nothing is coming.
type ScriptLine = {
  speaker: "me" | "them";
  text: string;
  cue: { cue: Cue; when: "with" | "late" } | null;
};

// A question that gets a cue, the wearer reading it out, a plain statement of the wearer's, a
// plain statement of theirs that gets none, an objection that gets a recovery, a line whose cue
// is late, and a line that gets none.
const FIXTURE_LIVE_SCRIPT: readonly ScriptLine[] = [
  {
    speaker: "them",
    text: "So what are you building on the glasses?",
    cue: {
      when: "with",
      cue: {
        id: "live-cue-1",
        kind: "say",
        text: "I built a coach that shows me the next line to say in a meeting.",
      },
    },
  },
  {
    speaker: "me",
    text: "I built a coach that shows me the next line to say in meetings.",
    cue: null,
  },
  { speaker: "me", text: "It runs on the Even G2 with my phone in my pocket.", cue: null },
  { speaker: "them", text: "We tried smart glasses at the office last year.", cue: null },
  {
    speaker: "them",
    text: "Honestly, glasses like these feel creepy to the people around you.",
    cue: {
      when: "with",
      cue: {
        id: "live-cue-2",
        kind: "say",
        text: "Fair. Nothing is recorded or stored, and I tell people before we start.",
        risk: true,
      },
    },
  },
  {
    speaker: "them",
    text: "How would you get it in front of real users?",
    cue: {
      when: "late",
      cue: {
        id: "live-cue-3",
        kind: "ask",
        text: "Ask if they would pilot it with one team for a month.",
      },
    },
  },
  { speaker: "them", text: "And who would pay for it, the team or each person?", cue: null },
];

type LiveTiming = { liveStepMs: number; wordMs: number; attributionMs: number };

// The relay's order for each line: its words as unknown while they are spoken, the whole line as
// unknown when the turn ends, and attributionMs later the decided speaker, with a cue if one was
// ready. A line starts liveStepMs after the previous one was decided.
function liveReplies(
  script: readonly ScriptLine[],
  { liveStepMs, wordMs, attributionMs }: LiveTiming,
): Reply[] {
  const replies: Reply[] = [];
  const at = (message: ServerMessage, afterMs: number) =>
    replies.push({ message, afterMs, live: true });
  let decidedAtMs = 0;
  let late: Cue | null = null;
  for (const { speaker, text, cue } of script) {
    const startMs = decidedAtMs + liveStepMs;
    const words = text.split(" ");
    words.forEach((_, index) => {
      const final = index === words.length - 1;
      const said = words.slice(0, index + 1).join(" ");
      at({ type: "heard", speaker: "unknown", text: said, final }, startMs + (index + 1) * wordMs);
      if (index === 1 && late !== null) {
        at({ type: "cue", cue: late }, startMs + 2 * wordMs);
        late = null;
      }
    });
    decidedAtMs = startMs + words.length * wordMs + attributionMs;
    at({ type: "heard", speaker, text, final: true }, decidedAtMs);
    if (cue?.when === "with") at({ type: "cue", cue: cue.cue }, decidedAtMs);
    if (cue === null && speaker === "them") at({ type: "no_cue" }, decidedAtMs);
    if (cue?.when === "late") late = cue.cue;
  }
  return replies;
}

const immediate = (message: ServerMessage): Reply => ({ message, afterMs: 0 });

const notFound = (message: string): ServerMessage => ({
  type: "error",
  code: "not_found",
  message,
});

const TOO_SHORT: ServerMessage = {
  type: "error",
  code: "bad_message",
  message: "Too short to debrief",
};

const NOT_CAUGHT: ServerMessage = {
  type: "error",
  code: "bad_message",
  message: "Did not catch that",
};

function namedPerson(text: string): BriefRequest | null {
  const match = NAMED_PERSON.exec(text);
  if (match === null) return null;
  return { name: (match[1] ?? "").trim(), company: (match[2] ?? "").trim(), goal: "" };
}

// "<name> from <company>, I want <goal>": the words before the goal clause name the person.
function parseBriefRequest(text: string): BriefRequest | null {
  const clause = GOAL_CLAUSE.exec(text);
  if (clause === null) return null;
  const who = text.slice(0, clause.index).replace(/[\s,.;:!?]+$/, "");
  const [name = "", company = ""] = who.split(/\s+from\s+/i).map((part) => part.trim());
  const goal = text
    .slice(clause.index + clause[0].length)
    .replace(/^\s*(?:to\s+)?/i, "")
    .replace(/[\s.!?]+$/, "");
  return { name, company, goal };
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// Four prepared answers fill two pages. A brief with no goal gets one, as the model writes fewer
// when it knows less of what the wearer wants.
export const FIXTURE_IF_ASKED: readonly IfAsked[] = [
  {
    question: "What retention do you have, not just users?",
    answer: "I have weekly users, not retention yet. Which number would you want to see?",
  },
  {
    question: "Why would TON care about glasses?",
    answer: "My G2 plugin is a wearable app, the surface you called next for wearables.",
  },
  {
    question: "Who else is on the team?",
    answer: "Right now it is me. What would you need to see from a solo founder?",
  },
  {
    question: "Is this a token project?",
    answer: "No. It is an app with 1,200 weekly users, and the glasses build on it.",
  },
];

function briefFor(text: string, request: BriefRequest): Brief {
  const ifAsked = FIXTURE_IF_ASKED.slice(0, request.goal === "" ? 1 : FIXTURE_IF_ASKED.length);
  if (/\belena\b/i.test(text)) {
    return { ...FIXTURE_BRIEF, goal: request.goal === "" ? "" : FIXTURE_BRIEF.goal, ifAsked };
  }
  return {
    ...FIXTURE_BRIEF,
    id: `brief-${slug(request.name) || "person"}`,
    person: { ...FIXTURE_BRIEF.person, name: request.name, company: request.company },
    goal: request.goal,
    ifAsked,
  };
}

export type AudioTally = { frames: number; bytes: number };

export type FixtureLink = RelayLink & { audioReceived(): AudioTally };

type Progress = { step: ResearchStep; status: ResearchStatus; detail: string; afterMs: number };

const progress = (
  step: ResearchStep,
  status: ResearchStatus,
  detail: string,
  afterMs: number,
): Progress => ({ step, status, detail, afterMs });

export function createFixtureLink(options: {
  now: () => Date;
  delayMs: number;
  researchStepMs?: number;
  failSteps?: readonly SourceStep[];
  // Which FIXTURE_AUDIO_SCRIPT line the first audio_stop plays.
  audioScriptStart?: number;
  liveStepMs?: number;
  // Between the words of a scripted line.
  wordMs?: number;
  // From the end of a scripted line to its decided speaker.
  attributionMs?: number;
  debriefMs?: number;
  // From the brief to the same brief sent again with its prepared answers.
  answersMs?: number;
  // False plays a day with no meeting coming up.
  meeting?: boolean;
}): FixtureLink {
  const stepMs = options.researchStepMs ?? 250;
  const timing: LiveTiming = {
    liveStepMs: options.liveStepMs ?? 1500,
    wordMs: options.wordMs ?? 300,
    attributionMs: options.attributionMs ?? 900,
  };
  const debriefMs = options.debriefMs ?? 1200;
  const answersMs = options.answersMs ?? 1500;
  const failSteps = options.failSteps ?? [];
  const handlers: Array<(message: ServerMessage) => void> = [];
  // Each debrief plan's conversation, saved to recent once the plan is executed.
  const debriefPlans = new Map<string, ConversationSummary>();
  let recent: ConversationSummary[] = [];
  const liveTimers = new Set<ReturnType<typeof setTimeout>>();
  let audioStops = options.audioScriptStart ?? 0;
  let plansMade = 0;
  let lastBrief: Brief | null = null;
  // Staged briefs, newest first, as the relay lists them.
  let staged: { brief: Brief; summary: StagedBrief }[] = [];
  let conversationsStarted = 0;
  // `lines` counts the scripted lines the wearer has heard so far.
  let conversation: {
    id: string;
    brief: Brief | null;
    cuesRequested: number;
    lines: number;
  } | null = null;
  const audio: AudioTally = { frames: 0, bytes: 0 };

  // A second live_start, as after a reconnect, resumes the conversation without replaying it.
  function liveStart(briefId: string | null): Reply[] {
    const resumed = conversation !== null;
    if (conversation === null) {
      conversationsStarted += 1;
      conversation = {
        id: `conv-${conversationsStarted}`,
        brief: briefId === null ? null : findBrief(briefId),
        cuesRequested: 0,
        lines: 0,
      };
    }
    const listening = immediate({
      type: "live_state",
      state: "listening",
      conversationId: conversation.id,
    });
    if (resumed) return [listening];
    return [listening, ...liveReplies(FIXTURE_LIVE_SCRIPT, timing)];
  }

  function cueRequest(): Reply[] {
    if (conversation === null) return [];
    const index = conversation.cuesRequested % FIXTURE_CUES.length;
    conversation.cuesRequested += 1;
    const cue = FIXTURE_CUES[index];
    return cue === undefined ? [] : [immediate({ type: "cue", cue })];
  }

  function debriefPlan(conversationId: string, brief: Brief | null): ActionPlan {
    plansMade += 1;
    const id = `plan-${plansMade}`;
    const name = brief?.person.name ?? "your contact";
    debriefPlans.set(id, {
      conversationId,
      personName: brief?.person.name ?? "Unknown",
      company: brief?.person.company ?? "",
      goal: brief?.goal ?? "",
      outcome: FIXTURE_DEBRIEF.outcome,
      atIso: options.now().toISOString(),
    });
    return {
      id,
      kind: "DEBRIEF",
      title: `Debrief with ${name}`,
      items: [
        {
          id: "conversation",
          enabled: true,
          action: { kind: "NOTION_SAVE_CONVERSATION", title: `Conversation with ${name}` },
        },
        { id: "person", enabled: true, action: { kind: "NOTION_UPDATE_PERSON", name } },
        {
          id: "lessons",
          enabled: true,
          action: { kind: "NOTION_ADD_LESSONS", lessons: FIXTURE_DEBRIEF.lessons },
        },
      ],
    };
  }

  // The debrief takes a moment to write, like the relay's model call. Like the relay, a
  // conversation in which nothing was said is too short to debrief.
  function liveStop(): Reply[] {
    if (conversation === null) return [];
    for (const timer of liveTimers) clearTimeout(timer);
    liveTimers.clear();
    const { id, brief, lines } = conversation;
    conversation = null;
    const ended = immediate({ type: "live_state", state: "ended", conversationId: id });
    if (lines === 0) return [ended, immediate(TOO_SHORT)];
    return [
      ended,
      {
        message: {
          type: "debrief",
          debrief: { ...FIXTURE_DEBRIEF, conversationId: id },
          plan: debriefPlan(id, brief),
        },
        afterMs: debriefMs,
      },
    ];
  }

  function findBrief(briefId: string): Brief | null {
    if (lastBrief?.id === briefId) return lastBrief;
    return staged.find((entry) => entry.brief.id === briefId)?.brief ?? null;
  }

  // Every source starts at once and reports back one step apart, then the brief is written.
  const writingAtMs = (SOURCE_STEPS.length + 1) * stepMs;
  const briefAtMs = writingAtMs + stepMs;
  const researchSteps = (): Progress[] => [
    ...SOURCE_STEPS.map((step) => progress(step, "started", "", 0)),
    ...SOURCE_STEPS.map((step, index) =>
      failSteps.includes(step)
        ? progress(step, "failed", "Unavailable", (index + 1) * stepMs)
        : progress(step, "done", DONE_DETAILS[step], (index + 1) * stepMs),
    ),
    progress("writing", "started", "", writingAtMs),
    progress("writing", "done", "Ready", briefAtMs),
  ];

  // Like the relay, the brief goes out at once and again with its prepared answers.
  function research(text: string, request: BriefRequest): Reply[] {
    const brief = briefFor(text, request);
    lastBrief = brief;
    return [
      ...researchSteps().map(({ afterMs, ...step }) => ({
        message: { type: "research_progress", ...step } as const,
        afterMs,
      })),
      { message: { type: "brief", brief: { ...brief, ifAsked: [] } }, afterMs: briefAtMs },
      { message: { type: "brief", brief }, afterMs: briefAtMs + answersMs },
    ];
  }

  function utterance(text: string): Reply[] {
    const request = parseBriefRequest(text) ?? namedPerson(text);
    if (request === null) return [immediate(NOT_CAUGHT)];
    if (request.name === "") return [immediate(notFound(`No person named in "${text}"`))];
    return research(text, request);
  }

  const snapshot = (at: Date): ServerMessage => {
    const radar = fixtureRadar(at);
    return {
      type: "snapshot",
      radar: {
        nextUp: options.meeting === false ? null : radar.nextUp,
        recent,
        staged: staged.map((entry) => entry.summary),
      },
    };
  };

  // Like the relay, the run reports under its stageId, and the brief is listed in a snapshot
  // without being sent, so the lens stays where it is.
  function stage(stageId: string, text: string, at: Date): Reply[] {
    const request = parseBriefRequest(text) ?? namedPerson(text);
    if (request === null || request.name === "") {
      return [immediate({ type: "stage_failed", stageId, message: "Did not catch that" })];
    }
    const brief = { ...briefFor(text, request), createdAt: at.toISOString() };
    const summary = stagedBrief(brief);
    staged = [{ brief, summary }, ...staged.filter((entry) => entry.brief.id !== brief.id)].slice(
      0,
      STAGED_BRIEFS_MAX,
    );
    return [
      ...researchSteps().map(({ afterMs, ...step }) => ({
        message: { type: "stage_progress", stageId, ...step } as const,
        afterMs,
      })),
      { message: { type: "brief_staged", stageId, staged: summary }, afterMs: briefAtMs },
      { message: snapshot(at), afterMs: briefAtMs },
    ];
  }

  // Like the relay, a saved conversation joins recent and a fresh snapshot follows the result.
  function execute(planId: string, itemIds: string[], at: Date): Reply[] {
    const saved = debriefPlans.get(planId);
    if (saved === undefined) return [immediate(notFound(`No plan "${planId}"`))];
    debriefPlans.delete(planId);
    recent = [saved, ...recent].slice(0, RECENT_CONVERSATIONS_MAX);
    return [
      immediate({
        type: "executed",
        planId,
        results: itemIds.map((itemId) => ({ itemId, ok: true })),
      }),
      immediate(snapshot(at)),
    ];
  }

  function answer(message: ClientMessage, at: Date): Reply[] {
    switch (message.type) {
      case "hello":
        return [immediate(snapshot(at))];
      case "utterance":
        return utterance(message.text);
      case "audio_stop": {
        const text = FIXTURE_AUDIO_SCRIPT[audioStops % FIXTURE_AUDIO_SCRIPT.length] ?? "";
        audioStops += 1;
        return [immediate({ type: "transcript", text, final: true }), ...utterance(text)];
      }
      case "open_brief": {
        const brief = findBrief(message.briefId);
        return [
          immediate(
            brief === null ? notFound(`No brief "${message.briefId}"`) : { type: "brief", brief },
          ),
        ];
      }
      case "stage_brief":
        return stage(message.stageId, message.text, at);
      case "execute":
        return execute(message.planId, message.itemIds, at);
      case "discard":
        debriefPlans.delete(message.planId);
        return [];
      case "live_start":
        return liveStart(message.briefId);
      case "cue_request":
        return cueRequest();
      case "live_stop":
        return liveStop();
      // A cancelled recording plays no script step, like the relay that never transcribes it.
      case "audio_start":
      case "audio_cancel":
        return [];
    }
  }

  return {
    send(message) {
      answer(message, options.now()).forEach((reply, index) => {
        const timer = setTimeout(
          () => {
            liveTimers.delete(timer);
            if (reply.live && conversation !== null && reply.message.type === "heard") {
              conversation.lines += 1;
            }
            for (const handler of handlers) handler(reply.message);
          },
          reply.live
            ? options.delayMs + reply.afterMs
            : options.delayMs * (index + 1) + reply.afterMs,
        );
        if (reply.live) liveTimers.add(timer);
      });
    },
    sendAudio(pcm) {
      audio.frames += 1;
      audio.bytes += pcm.byteLength;
    },
    onMessage(handler) {
      handlers.push(handler);
    },
    audioReceived: () => ({ ...audio }),
  };
}
