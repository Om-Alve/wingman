import {
  type ActionPlan,
  type Brief,
  type ClientMessage,
  type ContactDossier,
  FIXTURE_BRIEF,
  FIXTURE_CONTACTS,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fixtureRadar,
  type IntroSummary,
  type ResearchStatus,
  type ResearchStep,
  type ServerMessage,
} from "@backchannel/shared";
import type { RelayLink } from "./link";

// Each audio_stop stands in for the next utterance, so a scripted walk is deterministic.
export const FIXTURE_AUDIO_SCRIPT = [
  "Elena from TonX",
  "Intro Elena to Alex about Even G2 distribution",
  "Tim Cook from Apple, I want an internship",
] as const;

const INTRO_UTTERANCE = /^\s*intro\s+(\w+)\b.*?\bto\s+(\w+)(?:\s+about\s+(.+?))?[\s.!?]*$/i;
const GOAL_CLAUSE = /\b(?:i want|i['\u2019]d like|i need|my goal is|help me|prepare me)\b/i;

type IntroRequest = { personA: string; personB: string; context: string | null };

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

type DraftIntro = { optInItemId: string; intro: IntroSummary };

// `live` replies belong to the scripted conversation, which live_stop cuts short.
type Reply = { message: ServerMessage; afterMs: number; live?: true };

const [FIRST_CUE, SECOND_CUE] = FIXTURE_CUES;

// Six steps, one liveStepMs apart, alternating what the other person says with cues. The first
// line arrives as an interim result before its final one.
const FIXTURE_CONVERSATION: readonly ServerMessage[] = [
  { type: "heard", speaker: "them", text: "So what are you", final: false },
  { type: "heard", speaker: "them", text: "So what are you building on the glasses?", final: true },
  { type: "cue", cue: FIRST_CUE },
  {
    type: "heard",
    speaker: "them",
    text: "We only take teams that already have users.",
    final: true,
  },
  { type: "cue", cue: SECOND_CUE },
  { type: "heard", speaker: "them", text: "Hardware teams pitch in December.", final: true },
];

// Cues the script does not play come first when the wearer asks for one.
const SCRIPTED_CUES = 2;

const immediate = (message: ServerMessage): Reply => ({ message, afterMs: 0 });

const notFound = (message: string): ServerMessage => ({
  type: "error",
  code: "not_found",
  message,
});

const firstNameOf = (contact: ContactDossier) => contact.name.split(" ")[0] ?? contact.name;

function contactNamed(first: string): ContactDossier | undefined {
  return FIXTURE_CONTACTS.find(
    (contact) => firstNameOf(contact).toLowerCase() === first.toLowerCase(),
  );
}

function parseIntroRequest(text: string): IntroRequest | null {
  const match = text.match(INTRO_UTTERANCE);
  if (!match?.[1] || !match[2]) return null;
  return { personA: match[1], personB: match[2], context: match[3]?.trim() || null };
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

function briefFor(text: string, request: BriefRequest): Brief {
  if (/\belena\b/i.test(text)) return FIXTURE_BRIEF;
  return {
    ...FIXTURE_BRIEF,
    id: `brief-${slug(request.name) || "person"}`,
    person: { ...FIXTURE_BRIEF.person, name: request.name, company: request.company },
    goal: request.goal,
  };
}

function dossierMatching(text: string): ServerMessage {
  const lower = text.toLowerCase();
  const contact = FIXTURE_CONTACTS.find((candidate) =>
    lower.includes(firstNameOf(candidate).toLowerCase()),
  );
  return contact ? { type: "dossier", dossier: contact } : notFound(`No match for "${text}"`);
}

export type AudioTally = { frames: number; bytes: number };

export type FixtureLink = RelayLink & { audioReceived(): AudioTally };

const progress = (
  step: ResearchStep,
  status: ResearchStatus,
  detail: string,
  afterMs: number,
): Reply => ({ message: { type: "research_progress", step, status, detail }, afterMs });

export function createFixtureLink(options: {
  now: () => Date;
  delayMs: number;
  acceptDelayMs?: number;
  researchStepMs?: number;
  failSteps?: readonly SourceStep[];
  // Which FIXTURE_AUDIO_SCRIPT line the first audio_stop plays.
  audioScriptStart?: number;
  liveStepMs?: number;
  debriefMs?: number;
}): FixtureLink {
  const acceptDelayMs = options.acceptDelayMs ?? 4000;
  const stepMs = options.researchStepMs ?? 250;
  const liveStepMs = options.liveStepMs ?? 1500;
  const debriefMs = options.debriefMs ?? 1200;
  const failSteps = options.failSteps ?? [];
  const handlers: Array<(message: ServerMessage) => void> = [];
  const drafts = new Map<string, DraftIntro>();
  const debriefPlans = new Set<string>();
  const liveTimers = new Set<ReturnType<typeof setTimeout>>();
  let audioStops = options.audioScriptStart ?? 0;
  let plansMade = 0;
  let lastBrief: Brief | null = null;
  let conversationsStarted = 0;
  let conversation: { id: string; brief: Brief | null; cuesRequested: number } | null = null;
  const audio: AudioTally = { frames: 0, bytes: 0 };

  // A second live_start, as after a reconnect, resumes the conversation without replaying it.
  function liveStart(briefId: string | null): Reply[] {
    const resumed = conversation !== null;
    if (conversation === null) {
      conversationsStarted += 1;
      conversation = {
        id: `conv-${conversationsStarted}`,
        brief: lastBrief !== null && lastBrief.id === briefId ? lastBrief : null,
        cuesRequested: 0,
      };
    }
    const listening = immediate({
      type: "live_state",
      state: "listening",
      conversationId: conversation.id,
    });
    if (resumed) return [listening];
    return [
      listening,
      ...FIXTURE_CONVERSATION.map(
        (message, index): Reply => ({ message, afterMs: (index + 1) * liveStepMs, live: true }),
      ),
    ];
  }

  function cueRequest(): Reply[] {
    if (conversation === null) return [];
    const index = (SCRIPTED_CUES + conversation.cuesRequested) % FIXTURE_CUES.length;
    conversation.cuesRequested += 1;
    const cue = FIXTURE_CUES[index];
    return cue === undefined ? [] : [immediate({ type: "cue", cue })];
  }

  function debriefPlan(brief: Brief | null): ActionPlan {
    plansMade += 1;
    const id = `plan-${plansMade}`;
    const name = brief?.person.name ?? "your contact";
    debriefPlans.add(id);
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
        {
          id: "recap",
          enabled: true,
          action: { kind: "TG_SELF_MESSAGE", text: `Recap: ${FIXTURE_DEBRIEF.recap}` },
        },
      ],
    };
  }

  // The debrief takes a moment to write, like the relay's model call.
  function liveStop(): Reply[] {
    if (conversation === null) return [];
    for (const timer of liveTimers) clearTimeout(timer);
    liveTimers.clear();
    const { id, brief } = conversation;
    conversation = null;
    return [
      immediate({ type: "live_state", state: "ended", conversationId: id }),
      {
        message: {
          type: "debrief",
          debrief: { ...FIXTURE_DEBRIEF, conversationId: id },
          plan: debriefPlan(brief),
        },
        afterMs: debriefMs,
      },
    ];
  }

  // Every source starts at once and reports back one step apart, then the brief is written.
  function research(text: string, request: BriefRequest): Reply[] {
    const brief = briefFor(text, request);
    lastBrief = brief;
    const writingAtMs = (SOURCE_STEPS.length + 1) * stepMs;
    return [
      ...SOURCE_STEPS.map((step) => progress(step, "started", "", 0)),
      ...SOURCE_STEPS.map((step, index) =>
        failSteps.includes(step)
          ? progress(step, "failed", "Unavailable", (index + 1) * stepMs)
          : progress(step, "done", DONE_DETAILS[step], (index + 1) * stepMs),
      ),
      progress("writing", "started", "", writingAtMs),
      progress("writing", "done", "Ready", writingAtMs + stepMs),
      { message: { type: "brief", brief }, afterMs: writingAtMs + stepMs },
    ];
  }

  function planIntro(request: IntroRequest, at: Date): ServerMessage {
    const a = contactNamed(request.personA);
    const b = contactNamed(request.personB);
    if (a === undefined) return notFound(`No match for "${request.personA}"`);
    if (b === undefined) return notFound(`No match for "${request.personB}"`);
    if (b.telegramHandle === undefined) return notFound(`No Telegram handle for ${b.name}`);
    plansMade += 1;
    const id = `plan-${plansMade}`;
    const topic = request.context === null ? "" : ` re: ${request.context}`;
    const plan: ActionPlan = {
      id,
      kind: "WARM_INTRO",
      title: `Intro ${firstNameOf(a)} to ${firstNameOf(b)}`,
      items: [
        {
          id: "opt-in",
          enabled: true,
          action: {
            kind: "TG_OPT_IN",
            to: b.telegramHandle,
            text: `Want an intro to ${firstNameOf(a)} (${a.company})${topic}?`,
          },
        },
        {
          id: "log",
          enabled: true,
          action: {
            kind: "NOTION_LOG_INTRO",
            summary: `${firstNameOf(a)} <-> ${firstNameOf(b)} (Pending)`,
          },
        },
      ],
    };
    drafts.set(id, {
      optInItemId: "opt-in",
      intro: {
        id: `intro-${id}`,
        personAName: a.name,
        personBName: b.name,
        context: request.context ?? "",
        status: "PENDING_OPT_IN",
        updatedAt: at.toISOString(),
      },
    });
    return { type: "plan", plan };
  }

  function utterance(text: string, at: Date): Reply[] {
    const intro = parseIntroRequest(text);
    if (intro !== null) return [immediate(planIntro(intro, at))];
    const brief = parseBriefRequest(text);
    if (brief === null) return [immediate(dossierMatching(text))];
    if (brief.name === "") return [immediate(notFound(`No person named in "${text}"`))];
    return research(text, brief);
  }

  function execute(planId: string, itemIds: string[], at: Date): Reply[] {
    if (debriefPlans.delete(planId)) {
      return [
        immediate({
          type: "executed",
          planId,
          results: itemIds.map((itemId) => ({ itemId, ok: true })),
        }),
      ];
    }
    const draft = drafts.get(planId);
    if (draft === undefined) return [immediate(notFound(`No plan "${planId}"`))];
    drafts.delete(planId);
    const executed = immediate({
      type: "executed",
      planId,
      results: itemIds.map((itemId) => ({ itemId, ok: true })),
    });
    if (!itemIds.includes(draft.optInItemId)) return [executed];
    // The target tapping Accept on the opt-in card, after a pause.
    const acceptedAt = new Date(at.getTime() + acceptDelayMs).toISOString();
    return [
      executed,
      immediate({ type: "intro_update", intro: draft.intro }),
      {
        message: {
          type: "intro_update",
          intro: { ...draft.intro, status: "CONNECTED", updatedAt: acceptedAt },
        },
        afterMs: acceptDelayMs,
      },
    ];
  }

  function answer(message: ClientMessage, at: Date): Reply[] {
    switch (message.type) {
      case "hello":
        return [immediate({ type: "snapshot", radar: fixtureRadar(at) })];
      case "lookup":
        return [immediate(dossierMatching(message.query))];
      case "utterance":
        return utterance(message.text, at);
      case "open_dossier": {
        const contact = FIXTURE_CONTACTS.find((candidate) => candidate.id === message.contactId);
        return [
          immediate(
            contact
              ? { type: "dossier", dossier: contact }
              : notFound(`No contact "${message.contactId}"`),
          ),
        ];
      }
      case "audio_stop": {
        const text = FIXTURE_AUDIO_SCRIPT[audioStops % FIXTURE_AUDIO_SCRIPT.length] ?? "";
        audioStops += 1;
        return [immediate({ type: "transcript", text, final: true }), ...utterance(text, at)];
      }
      case "open_brief":
        return [
          immediate(
            lastBrief?.id === message.briefId
              ? { type: "brief", brief: lastBrief }
              : notFound(`No brief "${message.briefId}"`),
          ),
        ];
      case "execute":
        return execute(message.planId, message.itemIds, at);
      case "discard":
        drafts.delete(message.planId);
        debriefPlans.delete(message.planId);
        return [];
      case "live_start":
        return liveStart(message.briefId);
      case "cue_request":
        return cueRequest();
      case "live_stop":
        return liveStop();
      case "audio_start":
        return [];
    }
  }

  return {
    send(message) {
      answer(message, options.now()).forEach((reply, index) => {
        const timer = setTimeout(
          () => {
            liveTimers.delete(timer);
            for (const handler of handlers) handler(reply.message);
          },
          options.delayMs * (index + 1) + reply.afterMs,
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
