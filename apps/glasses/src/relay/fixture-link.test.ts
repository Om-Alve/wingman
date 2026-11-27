import {
  type ActionPlan,
  type Brief,
  BriefSchema,
  type ClientMessage,
  ContactDossierSchema,
  type Cue,
  FIXTURE_BRIEF,
  FIXTURE_CONTACTS,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fixtureRadar,
  PROTOCOL_VERSION,
  RadarSnapshotSchema,
  type ServerMessage,
  ServerMessageSchema,
  type Speaker,
} from "@backchannel/shared";
import { describe, expect, test, vi } from "vitest";
import { wrap } from "../app/text";
import { createFixtureLink, FIXTURE_IF_ASKED, type SourceStep } from "./fixture-link";

const NOW = new Date("2026-11-25T10:00:00.000Z");

const ALEX = FIXTURE_CONTACTS.find((contact) => contact.id === "alex-chen");

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

type SessionOptions = {
  researchStepMs?: number;
  liveStepMs?: number;
  wordMs?: number;
  attributionMs?: number;
  debriefMs?: number;
  answersMs?: number;
  failSteps?: SourceStep[];
  audioScriptStart?: number;
};

function session({
  researchStepMs = 0,
  liveStepMs = 0,
  wordMs = 0,
  attributionMs = 0,
  debriefMs = 0,
  answersMs = 0,
  ...rest
}: SessionOptions = {}) {
  const link = createFixtureLink({
    now: () => NOW,
    delayMs: 0,
    researchStepMs,
    liveStepMs,
    wordMs,
    attributionMs,
    debriefMs,
    answersMs,
    ...rest,
  });
  let received: ServerMessage[] = [];
  link.onMessage((reply) => received.push(reply));
  return {
    async exchange(message: ClientMessage, waitMs = 5): Promise<ServerMessage[]> {
      received = [];
      link.send(message);
      expect(received).toEqual([]);
      await settle(waitMs);
      return received;
    },
    received: () => received,
  };
}

const exchange = (message: ClientMessage) => session().exchange(message);

const TIM_BRIEF: Brief = {
  ...FIXTURE_BRIEF,
  id: "brief-tim-cook",
  person: { ...FIXTURE_BRIEF.person, name: "Tim Cook", company: "Apple" },
  goal: "an internship",
  ifAsked: [...FIXTURE_IF_ASKED],
};
const ONE_ANSWER = FIXTURE_IF_ASKED.slice(0, 1);

function researchFor(brief: Brief, failed: readonly string[] = []): ServerMessage[] {
  const done = (step: SourceStep, detail: string): ServerMessage =>
    failed.includes(step)
      ? { type: "research_progress", step, status: "failed", detail: "Unavailable" }
      : { type: "research_progress", step, status: "done", detail };
  return [
    { type: "research_progress", step: "profile", status: "started", detail: "" },
    { type: "research_progress", step: "playbook", status: "started", detail: "" },
    { type: "research_progress", step: "people", status: "started", detail: "" },
    { type: "research_progress", step: "posts", status: "started", detail: "" },
    { type: "research_progress", step: "web", status: "started", detail: "" },
    { type: "research_progress", step: "x", status: "started", detail: "" },
    done("profile", "Skills, resume, 3 projects"),
    done("playbook", "1 lesson"),
    done("people", "Profile found"),
    done("posts", "4 posts this month"),
    done("web", "3 articles"),
    done("x", "12 recent posts"),
    { type: "research_progress", step: "writing", status: "started", detail: "" },
    { type: "research_progress", step: "writing", status: "done", detail: "Ready" },
    { type: "brief", brief: { ...brief, ifAsked: [] } },
    { type: "brief", brief },
  ];
}

const TIM_RESEARCH = researchFor(TIM_BRIEF);
const ELENA_RESEARCH = researchFor({ ...FIXTURE_BRIEF, goal: "", ifAsked: ONE_ANSWER });

describe("demo dataset", () => {
  test("contacts and radar parse with the shared schemas", () => {
    expect(FIXTURE_CONTACTS.map((contact) => ContactDossierSchema.parse(contact).name)).toEqual([
      "Elena Volkova",
      "Alex Chen",
    ]);
    const radar = RadarSnapshotSchema.parse(fixtureRadar(NOW));
    expect(radar.nextUp?.startsAtIso).toBe("2026-11-25T10:08:00.000Z");
    expect(radar.nextUp?.dossier).toEqual(ALEX);
    expect(radar.recent).toEqual([]);
  });

  test("the four prepared answers parse and fit the lens: one question line, two answer lines", () => {
    expect(BriefSchema.parse(TIM_BRIEF).ifAsked).toEqual(FIXTURE_IF_ASKED);
    expect(
      FIXTURE_IF_ASKED.map(({ question, answer }) => [
        wrap(`Q: ${question}`).length,
        wrap(answer).length,
      ]),
    ).toEqual([
      [1, 2],
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
  });

  test("every string is ASCII", () => {
    const json = JSON.stringify([FIXTURE_CONTACTS, fixtureRadar(NOW)]);
    expect(json.match(/[^\x20-\x7e]/g)).toBeNull();
  });
});

const SILENT: ClientMessage[] = [
  { type: "audio_start" },
  { type: "audio_cancel" },
  { type: "discard", planId: "plan-1" },
  { type: "live_stop" },
  { type: "cue_request" },
];

const LISTENING_1: ServerMessage = {
  type: "live_state",
  state: "listening",
  conversationId: "conv-1",
};
const QUESTION = "So what are you building on the glasses?";
const SAID = "I built a coach that shows me the next line to say in meetings.";
const STATEMENT = "It runs on the Even G2 with my phone in my pocket.";
const THEIRS = "We tried smart glasses at the office last year.";
const OBJECTION = "Honestly, glasses like these feel creepy to the people around you.";
const LATE = "How would you get it in front of real users?";
const LAST = "And who would pay for it, the team or each person?";
const SAY_CUE: Cue = {
  id: "live-cue-1",
  kind: "say",
  text: "I built a coach that shows me the next line to say in a meeting.",
};
const RISK_CUE: Cue = {
  id: "live-cue-2",
  kind: "say",
  text: "Fair. Nothing is recorded or stored, and I tell people before we start.",
  risk: true,
};
const LATE_CUE: Cue = {
  id: "live-cue-3",
  kind: "ask",
  text: "Ask if they would pilot it with one team for a month.",
};
const heard = (speaker: Speaker, text: string, final = true): ServerMessage => ({
  type: "heard",
  speaker,
  text,
  final,
});
const interims = (text: string): ServerMessage[] => {
  const words = text.split(" ");
  return words
    .slice(0, -1)
    .map((_, index) => heard("unknown", words.slice(0, index + 1).join(" "), false));
};
// The relay's order: the words as unknown while spoken, the line as unknown when the turn ends,
// then the decided speaker with any cue, or no_cue for a line of theirs that gets none. The late
// cue lands after the next line's second word.
const CONVERSATION: ServerMessage[] = [
  heard("unknown", "So", false),
  heard("unknown", "So what", false),
  heard("unknown", "So what are", false),
  heard("unknown", "So what are you", false),
  heard("unknown", "So what are you building", false),
  heard("unknown", "So what are you building on", false),
  heard("unknown", "So what are you building on the", false),
  heard("unknown", QUESTION),
  heard("them", QUESTION),
  { type: "cue", cue: SAY_CUE },
  ...interims(SAID),
  heard("unknown", SAID),
  heard("me", SAID),
  ...interims(STATEMENT),
  heard("unknown", STATEMENT),
  heard("me", STATEMENT),
  ...interims(THEIRS),
  heard("unknown", THEIRS),
  heard("them", THEIRS),
  { type: "no_cue" },
  ...interims(OBJECTION),
  heard("unknown", OBJECTION),
  heard("them", OBJECTION),
  { type: "cue", cue: RISK_CUE },
  ...interims(LATE),
  heard("unknown", LATE),
  heard("them", LATE),
  heard("unknown", "And", false),
  heard("unknown", "And who", false),
  { type: "cue", cue: LATE_CUE },
  ...interims(LAST).slice(2),
  heard("unknown", LAST),
  heard("them", LAST),
  { type: "no_cue" },
];
const LIVE_START: ClientMessage = { type: "live_start", briefId: "brief-tim-cook" };

function debriefPlan(id: string, name: string): ActionPlan {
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

describe("fixture live conversation", () => {
  test("live_start answers listening, then the scripted conversation", async () => {
    const replies = await session().exchange(LIVE_START);
    expect(replies).toEqual([LISTENING_1, ...CONVERSATION]);
    expect(replies.map((message) => ServerMessageSchema.parse(message))).toEqual(replies);
    expect(replies).toHaveLength(88);
    expect(interims(SAID).at(-1)).toEqual(
      heard("unknown", "I built a coach that shows me the next line to say in", false),
    );
  });

  test("a second live_start resumes the conversation without replaying it", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    expect(await link.exchange(LIVE_START)).toEqual([LISTENING_1]);
  });

  test("cue_request answers the fixture cues in turn, at once", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    expect(await link.exchange({ type: "cue_request" })).toEqual([
      { type: "cue", cue: FIXTURE_CUES[0] },
    ]);
    expect(await link.exchange({ type: "cue_request" })).toEqual([
      { type: "cue", cue: FIXTURE_CUES[1] },
    ]);
  });

  test("live_stop ends the conversation, and a later live_start starts a new one", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    expect(await link.exchange({ type: "live_stop" })).toEqual([
      { type: "live_state", state: "ended", conversationId: "conv-1" },
      {
        type: "debrief",
        debrief: { ...FIXTURE_DEBRIEF, conversationId: "conv-1" },
        plan: debriefPlan("plan-1", "your contact"),
      },
    ]);
    expect(await link.exchange({ type: "cue_request" })).toEqual([]);
    expect(await link.exchange({ type: "live_stop" })).toEqual([]);
    expect(await link.exchange({ type: "live_start", briefId: null })).toEqual([
      { ...LISTENING_1, conversationId: "conv-2" },
      ...CONVERSATION,
    ]);
  });

  test("words arrive wordMs apart, the speaker attributionMs after the line, and the next line liveStepMs later", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({
        now: () => NOW,
        delayMs: 0,
        liveStepMs: 1500,
        wordMs: 300,
        attributionMs: 900,
      });
      const received: ServerMessage[] = [];
      link.onMessage((reply) => received.push(reply));
      link.send(LIVE_START);
      let elapsed = 0;
      const at = (ms: number) => {
        vi.advanceTimersByTime(ms - elapsed);
        elapsed = ms;
        return received.length;
      };
      // Eight words: 1800 to 3900 ms, then the speaker and the cue at 4800, the next line at 6600.
      expect([
        at(0),
        at(1799),
        at(1800),
        at(3899),
        at(3900),
        at(4799),
        at(4800),
        at(6599),
        at(6600),
      ]).toEqual([1, 1, 2, 8, 9, 9, 11, 11, 12]);
      expect(received.slice(8, 12)).toEqual([
        heard("unknown", QUESTION),
        heard("them", QUESTION),
        { type: "cue", cue: SAY_CUE },
        heard("unknown", "I", false),
      ]);
      link.send({ type: "live_stop" });
      vi.advanceTimersByTime(120_000);
      expect(received.slice(12).map((message) => message.type)).toEqual(["live_state", "debrief"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("no_cue for their plain statement arrives with its decided speaker", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({
        now: () => NOW,
        delayMs: 0,
        liveStepMs: 1500,
        wordMs: 300,
        attributionMs: 900,
      });
      const received: Array<{ message: ServerMessage; atMs: number }> = [];
      let elapsed = 0;
      link.onMessage((message) => received.push({ message, atMs: elapsed }));
      link.send(LIVE_START);
      for (; elapsed < 40_000; elapsed += 100) vi.advanceTimersByTime(100);
      const ended = received.find(({ message }) => equal(message, heard("unknown", THEIRS)));
      const decided = received.find(({ message }) => equal(message, heard("them", THEIRS)));
      const noCues = received.filter(({ message }) => message.type === "no_cue");
      expect(noCues.map(({ atMs }) => atMs)).toEqual([
        decided?.atMs,
        received.find(({ message }) => equal(message, heard("them", LAST)))?.atMs,
      ]);
      expect((decided?.atMs ?? 0) - (ended?.atMs ?? 0)).toBe(900);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the debrief arrives debriefMs after the end", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({ now: () => NOW, delayMs: 0, debriefMs: 1200 });
      const received: string[] = [];
      link.onMessage((reply) => received.push(reply.type));
      link.send(LIVE_START);
      vi.advanceTimersByTime(1800);
      link.send({ type: "live_stop" });
      const typesAt = (ms: number) => {
        vi.advanceTimersByTime(ms);
        return received.slice(2).join(",");
      };
      expect([typesAt(0), typesAt(1199), typesAt(1)]).toEqual([
        "live_state",
        "live_state",
        "live_state,debrief",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a conversation stopped before anything was said is too short to debrief", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({ now: () => NOW, delayMs: 0, liveStepMs: 1500 });
      const received: ServerMessage[] = [];
      link.onMessage((reply) => received.push(reply));
      link.send({ type: "live_start", briefId: null });
      vi.advanceTimersByTime(1799);
      link.send({ type: "live_stop" });
      vi.advanceTimersByTime(60_000);
      expect(received).toEqual([
        LISTENING_1,
        { type: "live_state", state: "ended", conversationId: "conv-1" },
        { type: "error", code: "bad_message", message: "Too short to debrief" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("after a brief, the debrief names its person and both messages parse", async () => {
    const link = session();
    await link.exchange({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
    await link.exchange(LIVE_START);
    const replies = await link.exchange({ type: "live_stop" });
    expect(replies).toEqual([
      { type: "live_state", state: "ended", conversationId: "conv-1" },
      {
        type: "debrief",
        debrief: { ...FIXTURE_DEBRIEF, conversationId: "conv-1" },
        plan: debriefPlan("plan-1", "Tim Cook"),
      },
    ]);
    expect(replies.map((message) => ServerMessageSchema.parse(message))).toEqual(replies);
  });

  test("execute on the debrief plan answers every selected item ok, once", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    await link.exchange({ type: "live_stop" });
    const itemIds = ["person", "lessons", "recap"];
    const saved = {
      conversationId: "conv-1",
      personName: "Unknown",
      company: "",
      goal: "",
      outcome: "progress",
      atIso: "2026-11-25T10:00:00.000Z",
    } as const;
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds })).toEqual([
      {
        type: "executed",
        planId: "plan-1",
        results: [
          { itemId: "person", ok: true },
          { itemId: "lessons", ok: true },
          { itemId: "recap", ok: true },
        ],
      },
      { type: "snapshot", radar: { ...fixtureRadar(NOW), recent: [saved] } },
    ]);
    expect(
      await link.exchange({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" }),
    ).toEqual([{ type: "snapshot", radar: { ...fixtureRadar(NOW), recent: [saved] } }]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test("a discarded debrief plan can no longer be executed", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    await link.exchange({ type: "live_stop" });
    expect(await link.exchange({ type: "discard", planId: "plan-1" })).toEqual([]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["recap"] })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test("sendAudio keeps counting frames during a conversation", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0, liveStepMs: 0 });
    link.send(LIVE_START);
    link.sendAudio(new Uint8Array(3200));
    link.sendAudio(new Uint8Array(3200));
    await settle();
    expect(link.audioReceived()).toEqual({ frames: 2, bytes: 6400 });
  });
});

describe("fixture link", () => {
  test("hello answers with the radar snapshot, asynchronously", async () => {
    expect(
      await exchange({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" }),
    ).toEqual([{ type: "snapshot", radar: fixtureRadar(NOW) }]);
  });

  test("with meeting false, hello answers with no meeting coming up", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0, meeting: false });
    const received: ServerMessage[] = [];
    link.onMessage((reply) => received.push(reply));
    link.send({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" });
    await settle();
    expect(received).toEqual([
      { type: "snapshot", radar: { nextUp: null, recent: [], staged: [] } },
    ]);
  });

  test("a person with no goal answers with research and the fixture brief without its goal", async () => {
    expect(await exchange({ type: "utterance", text: "Elena from TonX" })).toEqual(ELENA_RESEARCH);
  });

  test.each([
    ["a bare name", "Tim Cook", "brief-tim-cook", "Tim Cook", ""],
    ["a name from a company", "Bob from Acme", "brief-bob", "Bob", "Acme"],
  ])("%s briefs that person with no goal", async (_label, text, id, name, company) => {
    const brief =
      name === "Elena Volkova"
        ? { ...FIXTURE_BRIEF, goal: "", ifAsked: ONE_ANSWER }
        : {
            ...FIXTURE_BRIEF,
            id,
            person: { ...FIXTURE_BRIEF.person, name, company },
            goal: "",
            ifAsked: ONE_ANSWER,
          };
    expect((await exchange({ type: "utterance", text })).at(-1)).toEqual({ type: "brief", brief });
  });

  test("words that name nobody are not caught", async () => {
    expect(await exchange({ type: "utterance", text: "the quick brown fox" })).toEqual([
      { type: "error", code: "bad_message", message: "Did not catch that" },
    ]);
  });

  test("audio_stop cycles through a person with no goal, then a goal sentence", async () => {
    const link = session();
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      ...ELENA_RESEARCH,
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Tim Cook from Apple, I want an internship", final: true },
      ...TIM_RESEARCH,
    ]);
    expect((await link.exchange({ type: "audio_stop" }))[0]).toEqual({
      type: "transcript",
      text: "Elena from TonX",
      final: true,
    });
  });

  test("audio_cancel answers nothing and plays no script step", async () => {
    const link = session();
    expect(await link.exchange({ type: "audio_cancel" })).toEqual([]);
    expect((await link.exchange({ type: "audio_stop" }))[0]).toEqual({
      type: "transcript",
      text: "Elena from TonX",
      final: true,
    });
  });

  test("audioScriptStart picks the line the first audio_stop plays", async () => {
    const link = session({ audioScriptStart: 1 });
    expect((await link.exchange({ type: "audio_stop" }))[0]).toEqual({
      type: "transcript",
      text: "Tim Cook from Apple, I want an internship",
      final: true,
    });
    expect((await link.exchange({ type: "audio_stop" }))[0]).toEqual({
      type: "transcript",
      text: "Elena from TonX",
      final: true,
    });
  });

  test("execute of a plan the link never made is not_found", async () => {
    expect(await exchange({ type: "execute", planId: "plan-1", itemIds: ["save"] })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test("a goal utterance reports each source, then writing, then a brief for that person", async () => {
    const replies = await exchange({
      type: "utterance",
      text: "Tim Cook from Apple, I want an internship",
    });
    expect(replies).toEqual(TIM_RESEARCH);
    expect(BriefSchema.parse(TIM_BRIEF)).toEqual(TIM_BRIEF);
  });

  test.each([
    [
      "Satya Nadella from Microsoft. I'd like to pitch my startup!",
      "brief-satya-nadella",
      "Satya Nadella",
      "Microsoft",
      "pitch my startup",
    ],
    [
      "Jane Doe, my goal is to get a reference",
      "brief-jane-doe",
      "Jane Doe",
      "",
      "get a reference",
    ],
    ["Bob from Acme help me close the deal", "brief-bob", "Bob", "Acme", "close the deal"],
    ["Ada from Arm, prepare me", "brief-ada", "Ada", "Arm", ""],
  ])("%s names the person, company, and goal", async (text, id, name, company, goal) => {
    expect((await exchange({ type: "utterance", text })).at(-1)).toEqual({
      type: "brief",
      brief: {
        ...FIXTURE_BRIEF,
        id,
        person: { ...FIXTURE_BRIEF.person, name, company },
        goal,
        ifAsked: goal === "" ? ONE_ANSWER : [...FIXTURE_IF_ASKED],
      },
    });
  });

  test("a goal utterance that names Elena answers with the fixture brief itself", async () => {
    expect(
      (await exchange({ type: "utterance", text: "Elena from TonX, I need a Demo Day slot" })).at(
        -1,
      ),
    ).toEqual({ type: "brief", brief: { ...FIXTURE_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] } });
  });

  test("a goal with nobody before it is not_found", async () => {
    expect(await exchange({ type: "utterance", text: "I want an internship" })).toEqual([
      { type: "error", code: "not_found", message: 'No person named in "I want an internship"' },
    ]);
  });

  test("failSteps report failed with Unavailable and the brief still arrives", async () => {
    const link = session({ failSteps: ["posts", "x"] });
    expect(
      await link.exchange({ type: "utterance", text: "Tim Cook from Apple, I want an internship" }),
    ).toEqual(researchFor(TIM_BRIEF, ["posts", "x"]));
  });

  test("results arrive researchStepMs apart, after every source has started", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({
        now: () => NOW,
        delayMs: 0,
        researchStepMs: 250,
        answersMs: 0,
      });
      const received: ServerMessage[] = [];
      link.onMessage((reply) => received.push(reply));
      link.send({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
      const countAt = (ms: number) => {
        vi.advanceTimersByTime(ms);
        return received.length;
      };
      const elapsed = [0, 249, 250, 500, 1749, 1750, 1999, 2000];
      const counts = elapsed.map((ms, index) => countAt(ms - (elapsed[index - 1] ?? 0)));
      expect(counts).toEqual([6, 6, 7, 8, 12, 13, 13, 16]);
      expect(received).toEqual(TIM_RESEARCH);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the brief goes out with no prepared answers, then again with them answersMs later", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({
        now: () => NOW,
        delayMs: 0,
        researchStepMs: 0,
        answersMs: 1500,
      });
      const briefs: Brief[] = [];
      link.onMessage((reply) => {
        if (reply.type === "brief") briefs.push(reply.brief);
      });
      link.send({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
      vi.advanceTimersByTime(1499);
      expect(briefs).toEqual([{ ...TIM_BRIEF, ifAsked: [] }]);
      vi.advanceTimersByTime(1);
      expect(briefs).toEqual([{ ...TIM_BRIEF, ifAsked: [] }, TIM_BRIEF]);
      expect(briefs.map((brief) => brief.id)).toEqual(["brief-tim-cook", "brief-tim-cook"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("open_brief answers the last brief sent for its id, else not_found", async () => {
    const link = session();
    expect(await link.exchange({ type: "open_brief", briefId: "brief-tim-cook" })).toEqual([
      { type: "error", code: "not_found", message: 'No brief "brief-tim-cook"' },
    ]);
    await link.exchange({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
    expect(await link.exchange({ type: "open_brief", briefId: "brief-tim-cook" })).toEqual([
      { type: "brief", brief: TIM_BRIEF },
    ]);
    await link.exchange({ type: "utterance", text: "Elena from TonX, help me get a slot" });
    expect(await link.exchange({ type: "open_brief", briefId: "brief-tim-cook" })).toEqual([
      { type: "error", code: "not_found", message: 'No brief "brief-tim-cook"' },
    ]);
    expect(await link.exchange({ type: "open_brief", briefId: "brief-elena-volkova" })).toEqual([
      { type: "brief", brief: { ...FIXTURE_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] } },
    ]);
  });

  test("stage_brief reports under its stageId, then the identity line and a snapshot listing it", async () => {
    const link = session();
    const replies = await link.exchange({
      type: "stage_brief",
      stageId: "s1",
      text: "Tim Cook from Apple, I want an internship",
    });
    const staged = {
      briefId: "brief-tim-cook",
      name: "Tim Cook",
      company: "Apple",
      headline: FIXTURE_BRIEF.person.headline,
      goal: "an internship",
      createdAt: NOW.toISOString(),
    };
    const progress = researchFor(TIM_BRIEF).flatMap((message) =>
      message.type === "research_progress"
        ? [{ ...message, type: "stage_progress" as const, stageId: "s1" }]
        : [],
    );
    expect(replies).toEqual([
      ...progress,
      { type: "brief_staged", stageId: "s1", staged },
      { type: "snapshot", radar: { ...fixtureRadar(NOW), staged: [staged] } },
    ]);
    expect(replies.every((reply) => ServerMessageSchema.safeParse(reply).success)).toBe(true);
    expect(
      replies.some((reply) => reply.type === "research_progress" || reply.type === "brief"),
    ).toBe(false);

    expect(await link.exchange({ type: "open_brief", briefId: "brief-tim-cook" })).toEqual([
      { type: "brief", brief: { ...TIM_BRIEF, createdAt: NOW.toISOString() } },
    ]);
    expect(
      await link.exchange({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" }),
    ).toEqual([{ type: "snapshot", radar: { ...fixtureRadar(NOW), staged: [staged] } }]);
  });

  test("a staged brief stays openable after a spoken brief for someone else", async () => {
    const link = session();
    await link.exchange({ type: "stage_brief", stageId: "s1", text: "Tim Cook" });
    await link.exchange({ type: "utterance", text: "Elena from TonX" });
    expect(await link.exchange({ type: "open_brief", briefId: "brief-tim-cook" })).toMatchObject([
      { type: "brief", brief: { id: "brief-tim-cook" } },
    ]);
  });

  test("staging the same person again lists them once, newest first", async () => {
    const link = session();
    await link.exchange({ type: "stage_brief", stageId: "s1", text: "Tim Cook" });
    await link.exchange({ type: "stage_brief", stageId: "s2", text: "Bob from Acme" });
    const replies = await link.exchange({ type: "stage_brief", stageId: "s3", text: "Tim Cook" });
    const snapshot = replies.at(-1);
    if (snapshot?.type !== "snapshot") throw new Error("expected a snapshot last");
    expect(snapshot.radar.staged.map((brief) => brief.briefId)).toEqual([
      "brief-tim-cook",
      "brief-bob",
    ]);
  });

  test("a staged sentence that names nobody fails its stage", async () => {
    expect(await exchange({ type: "stage_brief", stageId: "s1", text: "what time is it" })).toEqual(
      [{ type: "stage_failed", stageId: "s1", message: "Did not catch that" }],
    );
  });

  test("a conversation started from a staged brief carries it into the debrief", async () => {
    const link = session();
    await link.exchange({ type: "stage_brief", stageId: "s1", text: "Tim Cook from Apple" });
    await link.exchange({ type: "live_start", briefId: "brief-tim-cook" }, 20);
    const replies = await link.exchange({ type: "live_stop" });
    expect(replies).toMatchObject([
      { type: "live_state", state: "ended" },
      { type: "debrief", plan: { title: "Debrief with Tim Cook" } },
    ]);
  });

  test.each(SILENT)("$type answers nothing", async (message) => {
    expect(await exchange(message)).toEqual([]);
  });

  test("sendAudio discards the bytes, answers nothing, and counts frames and bytes", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0 });
    const received: ServerMessage[] = [];
    link.onMessage((reply) => received.push(reply));
    expect(link.audioReceived()).toEqual({ frames: 0, bytes: 0 });
    link.sendAudio(new Uint8Array(3200));
    link.sendAudio(new Uint8Array(3200));
    link.sendAudio(new Uint8Array(1600));
    await settle();
    expect(link.audioReceived()).toEqual({ frames: 3, bytes: 8000 });
    expect(received).toEqual([]);
  });

  test("delivers to every handler", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0, researchStepMs: 0, answersMs: 0 });
    const first: string[] = [];
    const second: string[] = [];
    link.onMessage((reply) => first.push(reply.type));
    link.onMessage((reply) => second.push(reply.type));
    link.send({ type: "audio_stop" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(first).toEqual(["transcript", ...ELENA_RESEARCH.map((message) => message.type)]);
    expect(second).toEqual(first);
  });
});

const equal = (a: ServerMessage, b: ServerMessage) => JSON.stringify(a) === JSON.stringify(b);
