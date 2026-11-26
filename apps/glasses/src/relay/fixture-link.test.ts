import {
  type ActionPlan,
  ActionPlanSchema,
  type Brief,
  BriefSchema,
  type ClientMessage,
  ContactDossierSchema,
  FIXTURE_BRIEF,
  FIXTURE_CONTACTS,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fixtureRadar,
  PROTOCOL_VERSION,
  RadarSnapshotSchema,
  type ServerMessage,
  ServerMessageSchema,
} from "@backchannel/shared";
import { describe, expect, test, vi } from "vitest";
import { createFixtureLink, type SourceStep } from "./fixture-link";

const NOW = new Date("2026-11-25T10:00:00.000Z");

const ELENA = FIXTURE_CONTACTS.find((contact) => contact.id === "elena-volkova");
const ALEX = FIXTURE_CONTACTS.find((contact) => contact.id === "alex-chen");

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

type SessionOptions = {
  acceptDelayMs?: number;
  researchStepMs?: number;
  liveStepMs?: number;
  debriefMs?: number;
  failSteps?: SourceStep[];
  audioScriptStart?: number;
};

function session({
  acceptDelayMs = 0,
  researchStepMs = 0,
  liveStepMs = 0,
  debriefMs = 0,
  ...rest
}: SessionOptions = {}) {
  const link = createFixtureLink({
    now: () => NOW,
    delayMs: 0,
    acceptDelayMs,
    researchStepMs,
    liveStepMs,
    debriefMs,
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

function introPlan(id: string, text: string): ActionPlan {
  return {
    id,
    kind: "WARM_INTRO",
    title: "Intro Elena to Alex",
    items: [
      { id: "opt-in", enabled: true, action: { kind: "TG_OPT_IN", to: "alexchen", text } },
      {
        id: "log",
        enabled: true,
        action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
      },
    ],
  };
}

const G2_PLAN = introPlan("plan-1", "Want an intro to Elena (TonX) re: Even G2 distribution?");

const TIM_BRIEF: Brief = {
  ...FIXTURE_BRIEF,
  id: "brief-tim-cook",
  person: { ...FIXTURE_BRIEF.person, name: "Tim Cook", company: "Apple" },
  goal: "an internship",
};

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
    { type: "brief", brief },
  ];
}

const TIM_RESEARCH = researchFor(TIM_BRIEF);

describe("demo dataset", () => {
  test("contacts and radar parse with the shared schemas", () => {
    expect(FIXTURE_CONTACTS.map((contact) => ContactDossierSchema.parse(contact).name)).toEqual([
      "Elena Volkova",
      "Alex Chen",
    ]);
    const radar = RadarSnapshotSchema.parse(fixtureRadar(NOW));
    expect(radar.nextUp?.startsAtIso).toBe("2026-11-25T10:08:00.000Z");
    expect(radar.nextUp?.dossier).toEqual(ALEX);
    expect(radar.connectedToday).toBe(5);
    expect(
      radar.pendingIntros.map((intro) => `${intro.personAName} <-> ${intro.personBName}`),
    ).toEqual(["Elena Volkova <-> Alex Chen", "Maya Patel <-> Elena Volkova"]);
  });

  test("every string is ASCII", () => {
    const json = JSON.stringify([FIXTURE_CONTACTS, fixtureRadar(NOW)]);
    expect(json.match(/[^\x20-\x7e]/g)).toBeNull();
  });
});

const SILENT: ClientMessage[] = [
  { type: "audio_start" },
  { type: "discard", planId: "plan-1" },
  { type: "live_stop" },
  { type: "cue_request" },
];

const LISTENING_1: ServerMessage = {
  type: "live_state",
  state: "listening",
  conversationId: "conv-1",
};
const CONVERSATION: ServerMessage[] = [
  { type: "heard", speaker: "them", text: "So what are you", final: false },
  { type: "heard", speaker: "them", text: "So what are you building on the glasses?", final: true },
  { type: "cue", cue: FIXTURE_CUES[0] },
  {
    type: "heard",
    speaker: "them",
    text: "We only take teams that already have users.",
    final: true,
  },
  { type: "cue", cue: FIXTURE_CUES[1] },
  { type: "heard", speaker: "them", text: "Hardware teams pitch in December.", final: true },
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
      {
        id: "recap",
        enabled: true,
        action: {
          kind: "TG_SELF_MESSAGE",
          text: "Recap: Elena liked the G2 demo and wants traction numbers before offering a Demo Day slot.",
        },
      },
    ],
  };
}

describe("fixture live conversation", () => {
  test("live_start answers listening, then the scripted conversation", async () => {
    expect(await session().exchange(LIVE_START)).toEqual([LISTENING_1, ...CONVERSATION]);
    expect(CONVERSATION.map((message) => ServerMessageSchema.parse(message))).toEqual(CONVERSATION);
  });

  test("a second live_start resumes the conversation without replaying it", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    expect(await link.exchange(LIVE_START)).toEqual([LISTENING_1]);
  });

  test("cue_request answers the next cue at once, after the ones the script plays", async () => {
    const link = session();
    await link.exchange(LIVE_START);
    expect(await link.exchange({ type: "cue_request" })).toEqual([
      { type: "cue", cue: FIXTURE_CUES[2] },
    ]);
    expect(await link.exchange({ type: "cue_request" })).toEqual([
      { type: "cue", cue: FIXTURE_CUES[0] },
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

  test("steps arrive liveStepMs apart, and live_stop cuts the rest of the script", () => {
    vi.useFakeTimers();
    try {
      const link = createFixtureLink({ now: () => NOW, delayMs: 0, liveStepMs: 1500 });
      const received: ServerMessage[] = [];
      link.onMessage((reply) => received.push(reply));
      link.send(LIVE_START);
      const countAt = (ms: number) => {
        vi.advanceTimersByTime(ms);
        return received.length;
      };
      expect([countAt(0), countAt(1499), countAt(1), countAt(1500), countAt(1500)]).toEqual([
        1, 1, 2, 3, 4,
      ]);
      link.send({ type: "live_stop" });
      vi.advanceTimersByTime(60_000);
      expect(received.map((message) => message.type)).toEqual([
        "live_state",
        "heard",
        "heard",
        "cue",
        "live_state",
        "debrief",
      ]);
      expect(received.slice(0, 5)).toEqual([
        LISTENING_1,
        ...CONVERSATION.slice(0, 3),
        { type: "live_state", state: "ended", conversationId: "conv-1" },
      ]);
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
      vi.advanceTimersByTime(0);
      link.send({ type: "live_stop" });
      const typesAt = (ms: number) => {
        vi.advanceTimersByTime(ms);
        return received.slice(1).join(",");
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
    ]);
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

  test("lookup finds a contact by first name, case-insensitive", async () => {
    expect(await exchange({ type: "lookup", query: "check @ALEXchen" })).toEqual([
      { type: "dossier", dossier: ALEX },
    ]);
  });

  test("utterance answers with the first fixture contact named in it", async () => {
    expect(await exchange({ type: "utterance", text: "Elena from TonX, Alex knows her" })).toEqual([
      { type: "dossier", dossier: ELENA },
    ]);
  });

  test("an intro utterance answers with a warm intro plan", async () => {
    const [reply] = await exchange({
      type: "utterance",
      text: "Intro Elena from TonX to Alex about Even G2 distribution.",
    });
    expect(reply).toEqual({ type: "plan", plan: G2_PLAN });
    expect(ActionPlanSchema.parse(G2_PLAN)).toEqual(G2_PLAN);
  });

  test("an intro utterance is case-insensitive and the topic is optional", async () => {
    expect(await exchange({ type: "utterance", text: "INTRO elena TO alex" })).toEqual([
      { type: "plan", plan: introPlan("plan-1", "Want an intro to Elena (TonX)?") },
    ]);
  });

  test("an intro naming someone unknown is not_found", async () => {
    expect(await exchange({ type: "utterance", text: "Intro Bob to Alex about tea" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Bob"' },
    ]);
    expect(await exchange({ type: "utterance", text: "intro Elena to Zed" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Zed"' },
    ]);
  });

  test("an unknown name is not_found", async () => {
    expect(await exchange({ type: "utterance", text: "Bob from Acme" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Bob from Acme"' },
    ]);
    expect(await exchange({ type: "lookup", query: "nobody" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "nobody"' },
    ]);
  });

  test("open_dossier answers by id", async () => {
    expect(await exchange({ type: "open_dossier", contactId: "elena-volkova" })).toEqual([
      { type: "dossier", dossier: ELENA },
    ]);
    expect(await exchange({ type: "open_dossier", contactId: "ghost" })).toEqual([
      { type: "error", code: "not_found", message: 'No contact "ghost"' },
    ]);
  });

  test("audio_stop cycles through a lookup, an intro, and a brief", async () => {
    const link = session();
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      { type: "dossier", dossier: ELENA },
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      {
        type: "transcript",
        text: "Intro Elena to Alex about Even G2 distribution",
        final: true,
      },
      { type: "plan", plan: G2_PLAN },
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Tim Cook from Apple, I want an internship", final: true },
      ...TIM_RESEARCH,
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      { type: "dossier", dossier: ELENA },
    ]);
    expect((await link.exchange({ type: "audio_stop" }))[1]).toEqual({
      type: "plan",
      plan: { ...G2_PLAN, id: "plan-2" },
    });
  });

  test("audioScriptStart picks the line the first audio_stop plays", async () => {
    const link = session({ audioScriptStart: 2 });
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

  test("execute reports every item ok, then the intro goes pending, then connected", async () => {
    const link = session();
    await link.exchange({
      type: "utterance",
      text: "Intro Elena to Alex about Even G2 distribution",
    });
    const pending = {
      id: "intro-plan-1",
      personAName: "Elena Volkova",
      personBName: "Alex Chen",
      context: "Even G2 distribution",
      status: "PENDING_OPT_IN",
      updatedAt: "2026-11-25T10:00:00.000Z",
    } as const;
    expect(
      await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["opt-in", "log"] }),
    ).toEqual([
      {
        type: "executed",
        planId: "plan-1",
        results: [
          { itemId: "opt-in", ok: true },
          { itemId: "log", ok: true },
        ],
      },
      { type: "intro_update", intro: pending },
      { type: "intro_update", intro: { ...pending, status: "CONNECTED" } },
    ]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test("the target accepts only after acceptDelayMs", async () => {
    const link = session({ acceptDelayMs: 60 });
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    const early = await link.exchange({
      type: "execute",
      planId: "plan-1",
      itemIds: ["opt-in", "log"],
    });
    expect(early.map((message) => message.type)).toEqual(["executed", "intro_update"]);
    await settle(80);
    expect(link.received().at(-1)).toEqual({
      type: "intro_update",
      intro: {
        id: "intro-plan-1",
        personAName: "Elena Volkova",
        personBName: "Alex Chen",
        context: "",
        status: "CONNECTED",
        updatedAt: "2026-11-25T10:00:00.060Z",
      },
    });
  });

  test("execute without the opt-in item creates no intro", async () => {
    const link = session();
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
      { type: "executed", planId: "plan-1", results: [{ itemId: "log", ok: true }] },
    ]);
  });

  test("a discarded plan can no longer be executed", async () => {
    const link = session();
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    expect(await link.exchange({ type: "discard", planId: "plan-1" })).toEqual([]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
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
      brief: { ...FIXTURE_BRIEF, id, person: { ...FIXTURE_BRIEF.person, name, company }, goal },
    });
  });

  test("a goal utterance that names Elena answers with the fixture brief itself", async () => {
    expect(
      (await exchange({ type: "utterance", text: "Elena from TonX, I need a Demo Day slot" })).at(
        -1,
      ),
    ).toEqual({ type: "brief", brief: FIXTURE_BRIEF });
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
      const link = createFixtureLink({ now: () => NOW, delayMs: 0, researchStepMs: 250 });
      const received: ServerMessage[] = [];
      link.onMessage((reply) => received.push(reply));
      link.send({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
      const countAt = (ms: number) => {
        vi.advanceTimersByTime(ms);
        return received.length;
      };
      const elapsed = [0, 249, 250, 500, 1749, 1750, 1999, 2000];
      const counts = elapsed.map((ms, index) => countAt(ms - (elapsed[index - 1] ?? 0)));
      expect(counts).toEqual([6, 6, 7, 8, 12, 13, 13, 15]);
      expect(received).toEqual(TIM_RESEARCH);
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
      { type: "brief", brief: FIXTURE_BRIEF },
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
    const link = createFixtureLink({ now: () => NOW, delayMs: 0 });
    const first: string[] = [];
    const second: string[] = [];
    link.onMessage((reply) => first.push(reply.type));
    link.onMessage((reply) => second.push(reply.type));
    link.send({ type: "audio_stop" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect([first, second]).toEqual([
      ["transcript", "dossier"],
      ["transcript", "dossier"],
    ]);
  });
});
