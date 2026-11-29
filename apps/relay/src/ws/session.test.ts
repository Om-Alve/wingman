import {
  type ActionPlan,
  type ClientMessage,
  encodeMessage,
  FIXTURE_DEBRIEF,
  identityLine,
  parseClientMessage,
  type ServerMessage,
  type SpeakerRole,
  tagFrame,
} from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { seedDemo } from "../dev/seed";
import type { PlanExecution } from "../plans/execution";
import type { ScriptedSegment, SttPort } from "../ports/stt";
import { createServices, type Services } from "../services";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { wireRelay } from "../wiring";
import { Hub, sessionDeps } from "./hub";
import { BRIEFING_AUDIO_LIMIT_BYTES, type SessionDeps, STAGING_LIMIT, sttHints } from "./session";

const DEMO_TOKEN = "tok_demo";
const OTHER_TOKEN = "tok_other";

let services: Services;
let hub: Hub;
let execution: PlanExecution;

function pairDevice(uid: string): string {
  services.pairing.ensureUser(uid, uid);
  const { code } = services.pairing.issueCode(uid);
  const redeemed = services.pairing.redeem(code);
  if (!redeemed.ok) throw new Error(`pairing failed: ${redeemed.reason}`);
  return redeemed.deviceToken;
}

function connect() {
  const sent: ServerMessage[] = [];
  let closes = 0;
  const session = hub.connect({
    send: (message) => sent.push(message),
    close: () => {
      closes++;
    },
  });
  return {
    session,
    sent,
    closes: () => closes,
    receive: (message: ClientMessage) =>
      session.receive(parseClientMessage(encodeMessage(message))),
    receiveText: (text: string) => session.receive(parseClientMessage(text)),
  };
}

async function readySession(token = DEMO_TOKEN) {
  const client = connect();
  await client.receive({ type: "hello", protocol: 1, deviceToken: token });
  client.sent.length = 0;
  return client;
}

beforeEach(() => {
  vi.useFakeTimers();
  services = createServices(
    openDatabase(":memory:"),
    fakeDeps("2026-11-25T10:00:00.000Z", { tokens: [DEMO_TOKEN, OTHER_TOKEN] }),
    {
      deepgram: null,
      anthropic: null,
      openAiCompat: null,
      exa: null,
      notion: null,
      x: null,
      timeZone: "Asia/Dubai",
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    },
  );
  pairDevice("demo");
  pairDevice("u_other");
  seedDemo(services, "demo");
  ({ hub, execution } = wireRelay(services));
});

function useDeps(overrides: Partial<SessionDeps>): void {
  hub = new Hub({ ...sessionDeps(services, execution), ...overrides });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("session before hello", () => {
  test("no hello within 5 seconds closes with unauthorized", () => {
    const client = connect();
    vi.advanceTimersByTime(4_999);
    expect(client.sent).toEqual([]);
    expect(client.closes()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(client.sent).toEqual([
      { type: "error", code: "unauthorized", message: "No hello within 5 seconds" },
    ]);
    expect(client.closes()).toBe(1);
  });

  test("a hello with a bad token closes with unauthorized", async () => {
    const client = connect();
    await client.receive({ type: "hello", protocol: 1, deviceToken: "forged" });
    expect(client.sent).toEqual([
      { type: "error", code: "unauthorized", message: "Unknown device token" },
    ]);
    expect(client.closes()).toBe(1);
    expect(client.session.readyUid).toBeNull();
  });

  test("any other first message closes with unauthorized", async () => {
    const client = connect();
    await client.receive({ type: "utterance", text: "Elena from TonX" });
    expect(client.sent).toEqual([
      { type: "error", code: "unauthorized", message: "Send hello first" },
    ]);
    expect(client.closes()).toBe(1);
  });

  test("a wrong protocol number is a bad_message and closes", async () => {
    const client = connect();
    await client.receiveText(
      JSON.stringify({ type: "hello", protocol: 2, deviceToken: DEMO_TOKEN }),
    );
    expect(client.sent).toEqual([
      { type: "error", code: "bad_message", message: expect.stringContaining("protocol") },
    ]);
    expect(client.closes()).toBe(1);
  });

  test("a good hello yields exactly one snapshot and survives the hello deadline", async () => {
    const client = connect();
    await client.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    vi.advanceTimersByTime(60_000);
    expect(client.sent).toEqual([
      {
        type: "snapshot",
        radar: {
          nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
          recent: [],
          staged: [],
        },
      },
    ]);
    expect(client.closes()).toBe(0);
    expect(client.session.readyUid).toBe("demo");
  });

  test("a radar that rejects during hello yields upstream_failed and closes", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useDeps({ radar: () => Promise.reject(new Error("calendar down")) });
    const client = connect();
    await client.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    await client.receive({ type: "open_brief", briefId: "brief-elena-volkova" });

    expect(client.sent).toEqual([
      { type: "error", code: "upstream_failed", message: "Something went wrong" },
    ]);
    expect(client.closes()).toBe(1);
    expect(client.session.readyUid).toBeNull();
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  test("frames after the session closed are ignored", async () => {
    const client = connect();
    await client.receive({ type: "hello", protocol: 1, deviceToken: "forged" });
    await client.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    expect(client.sent).toHaveLength(1);
    expect(client.session.readyUid).toBeNull();
  });
});

describe("session when ready", () => {
  test.each<[string, ClientMessage, ServerMessage[]]>([
    [
      "an utterance that names nobody",
      { type: "utterance", text: "the quick brown fox jumps" },
      [{ type: "error", code: "bad_message", message: "Did not catch that" }],
    ],
    ["audio_start", { type: "audio_start" }, []],
    [
      "audio_stop without audio_start",
      { type: "audio_stop" },
      [{ type: "error", code: "bad_message", message: "Not recording" }],
    ],
    [
      "execute of an unknown plan",
      { type: "execute", planId: "p_1", itemIds: ["a"] },
      [{ type: "error", code: "not_found", message: 'No plan "p_1"' }],
    ],
    ["discard of an unknown plan", { type: "discard", planId: "p_1" }, []],
    ["hello again", { type: "hello", protocol: 1, deviceToken: DEMO_TOKEN }, []],
    [
      "live_stop with no conversation",
      { type: "live_stop" },
      [{ type: "error", code: "bad_message", message: "No conversation" }],
    ],
    [
      "open_brief of an unknown brief",
      { type: "open_brief", briefId: "brief-elena-volkova" },
      [{ type: "error", code: "not_found", message: 'No brief with id "brief-elena-volkova"' }],
    ],
  ])("%s", async (_label, message, expected) => {
    const client = await readySession();
    await client.receive(message);
    expect(client.sent).toEqual(expected);
    expect(client.closes()).toBe(0);
  });

  test("garbage text is a bad_message and the session stays open", async () => {
    const client = await readySession();
    await client.receiveText("not json");
    expect(client.sent).toEqual([
      { type: "error", code: "bad_message", message: expect.stringMatching(/^invalid JSON/) },
    ]);
    expect(client.closes()).toBe(0);

    await client.receive({ type: "utterance", text: "the quick brown fox jumps" });
    expect(client.sent.at(-1)).toEqual({
      type: "error",
      code: "bad_message",
      message: "Did not catch that",
    });
  });
});

const SAVED_PLAN: ActionPlan = {
  id: "p_saved",
  kind: "DEBRIEF",
  title: "Debrief: Elena",
  items: [
    {
      id: "save_conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova - a Demo Day slot" },
    },
  ],
};

describe("session intents", () => {
  test("a follow-up request is not something the coach does", async () => {
    const client = await readySession();
    await client.receive({ type: "utterance", text: "Great chat with Elena, send her our deck" });
    expect(client.sent).toEqual([
      { type: "error", code: "bad_message", message: "Did not catch that" },
    ]);
  });

  test("discard removes a plan without a reply", async () => {
    const client = await readySession();
    services.plans.save({ uid: "demo", plan: SAVED_PLAN });
    await client.receive({ type: "discard", planId: "p_saved" });
    expect(client.sent).toEqual([]);
    expect(services.plans.get("demo", "p_saved")).toBeNull();
  });

  test("a handler that rejects or throws yields upstream_failed and the session goes on", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useDeps({
      intents: {
        handleUtterance: () => Promise.reject(new Error("llm down")),
        discard: () => {
          throw new Error("db locked");
        },
      },
    });
    const client = await readySession();
    const FAILED: ServerMessage = {
      type: "error",
      code: "upstream_failed",
      message: "Something went wrong",
    };

    await client.receive({ type: "utterance", text: "Elena from TonX" });
    await client.receive({ type: "discard", planId: "p_1" });
    await client.receive({ type: "open_brief", briefId: "brief-1" });

    expect(client.sent).toEqual([
      FAILED,
      FAILED,
      { type: "error", code: "not_found", message: 'No brief with id "brief-1"' },
    ]);
    expect(client.closes()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  test("replies keep frame order even when the first handler resolves last", async () => {
    const SLOW: ServerMessage = { type: "transcript", text: "slow", final: true };
    const FAST: ServerMessage = { type: "transcript", text: "fast", final: true };
    useDeps({
      intents: {
        handleUtterance: (_uid, text) =>
          new Promise((resolve) =>
            text === "slow"
              ? setTimeout(() => resolve(SLOW), 100)
              : setTimeout(() => resolve(FAST), 10),
          ),
        discard: () => undefined,
      },
    });
    const client = await readySession();

    const first = client.receive({ type: "utterance", text: "slow" });
    const second = client.receive({ type: "utterance", text: "fast" });
    await vi.advanceTimersByTimeAsync(50);
    expect(client.sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([first, second]);
    expect(client.sent).toEqual([SLOW, FAST]);
  });
});

const TIM_UTTERANCE = "Tim Cook from Apple, I want an internship";
const ELENA_UTTERANCE = "Elena Volkova from TonX, I want a Demo Day slot";

function kinds(sent: readonly ServerMessage[]): string[] {
  return sent.map((message) => {
    switch (message.type) {
      case "research_progress":
        return `${message.step} ${message.status}`;
      case "brief":
        return `brief ${message.brief.person.name}, ${(message.brief.ifAsked ?? []).length} answers`;
      case "error":
        return `error ${message.message}`;
      default:
        return message.type;
    }
  });
}

const SIX_STARTED = [
  "profile started",
  "playbook started",
  "people started",
  "posts started",
  "web started",
  "x started",
];

const SIX_DONE = [
  "profile done",
  "playbook done",
  "people done",
  "posts done",
  "web done",
  "x done",
];

function storedBriefs(): unknown {
  return services.db.prepare("SELECT COUNT(*) AS count FROM briefs").get();
}

describe("session briefs", () => {
  test("a brief utterance replies nothing itself, then streams progress, the brief, and the brief with its answers", async () => {
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    expect(kinds(client.sent)).toEqual([
      ...SIX_STARTED,
      ...SIX_DONE,
      "writing started",
      "writing done",
      "brief Tim Cook, 0 answers",
      "brief Tim Cook, 2 answers",
    ]);
    const [first, second] = client.sent.flatMap((message) =>
      message.type === "brief" ? [message.brief.id] : [],
    );
    expect(second).toBe(first);
  });

  test("open_brief returns the stored brief", async () => {
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    const sent = client.sent.at(-1);
    if (sent?.type !== "brief") throw new Error(`expected a brief, got ${sent?.type}`);
    client.sent.length = 0;

    await client.receive({ type: "open_brief", briefId: sent.brief.id });
    expect(client.sent).toEqual([sent]);
  });

  test("a frame sent during research is answered before the brief", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(100);
    await client.receive({ type: "open_brief", briefId: "brief-1" });
    const missing = 'error No brief with id "brief-1"';
    expect(kinds(client.sent)).toEqual([...SIX_STARTED, missing]);

    await vi.advanceTimersByTimeAsync(400);
    expect(kinds(client.sent)).toEqual([
      ...SIX_STARTED,
      missing,
      ...SIX_DONE,
      "writing started",
      "writing done",
      "brief Tim Cook, 0 answers",
      "brief Tim Cook, 2 answers",
    ]);
  });

  test("a second brief aborts the first, so only the second brief arrives", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(100);
    await client.receive({ type: "utterance", text: ELENA_UTTERANCE });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(kinds(client.sent)).toEqual([
      ...SIX_STARTED,
      ...SIX_STARTED,
      ...SIX_DONE,
      "writing started",
      "writing done",
      "brief Elena Volkova, 0 answers",
      "brief Elena Volkova, 2 answers",
    ]);
    expect(storedBriefs()).toEqual({ count: 1 });
  });

  test("disposing the session aborts its research and stores nothing", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(100);
    hub.disconnect(client.session);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(kinds(client.sent)).toEqual(SIX_STARTED);
    expect(storedBriefs()).toEqual({ count: 0 });
  });

  test("an unexpected failure in the job is logged and sent as Research failed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useDeps({
      briefs: { run: () => Promise.reject(new Error("db locked")), get: () => null },
    });
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);

    expect(client.sent).toEqual([
      { type: "error", code: "upstream_failed", message: "Research failed" },
    ]);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

function staging(sent: readonly ServerMessage[]): string[] {
  return sent.map((message) => {
    switch (message.type) {
      case "stage_progress":
        return `${message.stageId} ${message.step} ${message.status}`;
      case "brief_staged":
        return `${message.stageId} staged ${identityLine(message.staged)}`;
      case "stage_failed":
        return `${message.stageId} failed ${message.message}`;
      case "snapshot":
        return `snapshot ${message.radar.staged.map((brief) => brief.name).join(", ")}`;
      default:
        return message.type;
    }
  });
}

const STAGE_STARTED = SIX_STARTED.map((step) => `s1 ${step}`);
const STAGE_DONE = SIX_DONE.map((step) => `s1 ${step}`);

describe("session staged briefs", () => {
  test("a staged sentence streams its own progress, then the identity line, then a snapshot listing it", async () => {
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);

    expect(staging(client.sent)).toEqual([
      ...STAGE_STARTED,
      ...STAGE_DONE,
      "s1 writing started",
      "s1 writing done",
      "s1 staged Tim Cook \u2014 CEO of Apple",
      "snapshot Tim Cook",
    ]);
    const staged = client.sent.find((message) => message.type === "brief_staged");
    if (staged?.type !== "brief_staged") throw new Error("expected brief_staged");
    expect(staged.staged).toMatchObject({
      name: "Tim Cook",
      company: "Apple",
      goal: "an internship",
    });
    expect(storedBriefs()).toEqual({ count: 1 });
  });

  test("opening a staged brief answers with the brief and its prepared answers at once", async () => {
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    const staged = client.sent.find((message) => message.type === "brief_staged");
    if (staged?.type !== "brief_staged") throw new Error("expected brief_staged");
    client.sent.length = 0;

    await client.receive({ type: "open_brief", briefId: staged.staged.briefId });
    expect(kinds(client.sent)).toEqual(["brief Tim Cook, 2 answers"]);
  });

  test("a staged brief survives a reconnect in the next hello's snapshot", async () => {
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    hub.disconnect(client.session);

    const again = connect();
    await again.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    expect(staging(again.sent)).toEqual(["snapshot Tim Cook"]);
  });

  test("a staged brief still lands in the store when its session closes mid-research", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(100);
    hub.disconnect(client.session);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(staging(client.sent)).toEqual(STAGE_STARTED);
    expect(storedBriefs()).toEqual({ count: 1 });
  });

  test("a sentence that names nobody fails its stage, and nothing is stored", async () => {
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: "the quick brown fox" });
    await vi.advanceTimersByTimeAsync(0);

    expect(staging(client.sent)).toEqual(["s1 failed Did not catch that"]);
    expect(storedBriefs()).toEqual({ count: 0 });
  });

  test("staging runs beside a spoken brief without cancelling it", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "utterance", text: ELENA_UTTERANCE });
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(kinds(client.sent).filter((kind) => kind.startsWith("brief "))).toEqual([
      "brief Elena Volkova, 0 answers",
      "brief Elena Volkova, 2 answers",
    ]);
    expect(staging(client.sent)).toContain("s1 staged Tim Cook \u2014 CEO of Apple");
    expect(storedBriefs()).toEqual({ count: 2 });
  });

  test("past the limit a stage fails at once, and a repeated stageId starts nothing", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    for (let n = 1; n <= STAGING_LIMIT; n++) {
      await client.receive({ type: "stage_brief", stageId: `s${n}`, text: TIM_UTTERANCE });
    }
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await client.receive({ type: "stage_brief", stageId: "s9", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    expect(staging(client.sent).filter((line) => line.includes("failed"))).toEqual([
      "s9 failed Too many briefs in progress",
    ]);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(storedBriefs()).toEqual({ count: STAGING_LIMIT });
    await client.receive({ type: "stage_brief", stageId: "s10", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(staging(client.sent)).toContain("s10 staged Tim Cook \u2014 CEO of Apple");
  });

  test("research that fails is logged and fails the stage, without an error on the lens", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useDeps({
      briefs: { run: () => Promise.reject(new Error("db locked")), get: () => null },
    });
    const client = await readySession();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);

    expect(client.sent).toEqual([
      { type: "stage_failed", stageId: "s1", message: "Research failed" },
    ]);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

const FRAME = new Uint8Array(3200);
const SPOKEN = "Great chat with Elena, send her our deck";

type StubStream = {
  hints: string[];
  written: number[];
  aborted: boolean;
  onInterim(text: string): void;
};

function stubStt(
  finish: () => Promise<string> = async () => "",
  overrides: Partial<SessionDeps> = {},
) {
  const streams: StubStream[] = [];
  const port: SttPort = {
    open({ hints, onInterim }) {
      const stream: StubStream = { hints, written: [], aborted: false, onInterim };
      streams.push(stream);
      return {
        write: (pcm) => {
          stream.written.push(pcm.byteLength);
        },
        finish,
        abort: () => {
          stream.aborted = true;
        },
      };
    },
    openLive: () => ({ write: () => undefined, close: async () => undefined }),
  };
  useDeps({ stt: port, ...overrides });
  return streams;
}

describe("session audio", () => {
  test("start, frames, stop yields the interim, the final transcript, then the routed reply", async () => {
    services.fakes.stt?.script([SPOKEN]);
    const client = await readySession();

    const sending = [
      client.receive({ type: "audio_start" }),
      ...Array.from({ length: 12 }, () => client.session.receiveAudio(FRAME)),
      client.receive({ type: "audio_stop" }),
    ];
    await Promise.all(sending);

    expect(client.sent).toEqual([
      { type: "transcript", text: "Great", final: false },
      { type: "transcript", text: SPOKEN, final: true },
      { type: "error", code: "bad_message", message: "Did not catch that" },
    ]);
    expect(services.fakes.stt?.lastFinished()).toEqual({ frames: 12, bytes: 38_400 });
  });

  test("an empty transcript is sent as final and then routed like an empty utterance", async () => {
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_stop" });

    expect(client.sent).toEqual([
      { type: "transcript", text: "", final: true },
      { type: "error", code: "bad_message", message: "Did not catch that" },
    ]);
  });

  test("audio_start opens a stream with the wearer's names and companies as hints", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    expect(streams.map((stream) => stream.hints)).toEqual([
      ["Alex Chen", "Elena Volkova", "Sequoia", "TonX"],
    ]);
  });

  test("frames before hello, while idle, and after stop are ignored", async () => {
    const streams = stubStt();
    const client = connect();
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(Uint8Array.of(1, 2));
    await client.receive({ type: "audio_stop" });
    await client.session.receiveAudio(FRAME);

    expect(streams.map((stream) => stream.written)).toEqual([[2]]);
  });

  test("a second audio_start aborts the first stream and silences its interims", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(Uint8Array.of(7));
    streams[0]?.onInterim("stale");
    streams[1]?.onInterim("fresh");

    expect(streams.map(({ written, aborted }) => ({ written, aborted }))).toEqual([
      { written: [3200], aborted: true },
      { written: [1], aborted: false },
    ]);
    expect(client.sent).toEqual([{ type: "transcript", text: "fresh", final: false }]);
  });

  test("a stream takes at most 60 seconds of audio and drops every frame past it", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    for (let frame = 0; frame < 601; frame++) await client.session.receiveAudio(FRAME);
    await client.session.receiveAudio(Uint8Array.of(1));

    const written = streams[0]?.written ?? [];
    expect(written.length).toBe(600);
    expect(written.reduce((sum, bytes) => sum + bytes, 0)).toBe(1_920_000);
  });

  test("a frame over 64 KB is dropped", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(new Uint8Array(65_537));
    await client.session.receiveAudio(new Uint8Array(65_536));

    expect(streams.map((stream) => stream.written)).toEqual([[65_536]]);
  });

  test("a finish that rejects yields upstream_failed and returns to idle", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubStt(() => Promise.reject(new Error("Deepgram: socket hang up")));
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.receive({ type: "audio_stop" });
    await client.receive({ type: "audio_stop" });

    expect(client.sent).toEqual([
      { type: "error", code: "upstream_failed", message: "Speech recognition failed" },
      { type: "error", code: "bad_message", message: "Not recording" },
    ]);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  test("audio_cancel aborts the recording and replies nothing, so no brief starts", async () => {
    const streams = stubStt(async () => "Tim Cook from Apple, I want an internship");
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_cancel" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_cancel" });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(streams.map(({ written, aborted }) => ({ written, aborted }))).toEqual([
      { written: [3200], aborted: true },
    ]);
    expect(client.sent).toEqual([]);
    await client.receive({ type: "audio_stop" });
    expect(client.sent).toEqual([{ type: "error", code: "bad_message", message: "Not recording" }]);
  });

  function briefingAudio(finish: () => Promise<string> = async () => SPOKEN) {
    const shared: Array<{ uid: string; pcm: number[] }> = [];
    stubStt(finish, {
      onBriefingAudio: (uid, pcm) => shared.push({ uid, pcm: [...pcm] }),
    });
    return shared;
  }

  test("a transcribed briefing's audio is shared once, in order, after its transcript", async () => {
    const shared = briefingAudio();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(Uint8Array.of(1, 2, 3));
    await client.session.receiveAudio(Uint8Array.of(4, 5));
    expect(shared).toEqual([]);
    await client.receive({ type: "audio_stop" });

    expect(shared).toEqual([{ uid: "demo", pcm: [1, 2, 3, 4, 5] }]);
    expect(client.sent[0]).toEqual({ type: "transcript", text: SPOKEN, final: true });
  });

  test("a relay with voiceprints learns the wearer's voice from a transcribed briefing", async () => {
    const enrolled: Array<{ uid: string; pcm: number[] }> = [];
    services = {
      ...services,
      voiceprints: {
        enroll: (uid, pcm) => void enrolled.push({ uid, pcm: [...pcm] }),
        judge: () => ({ role: "unknown", alike: null }),
      },
    };
    stubStt(async () => SPOKEN);
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(Uint8Array.of(1, 2, 3));
    await client.receive({ type: "audio_stop" });

    expect(enrolled).toEqual([{ uid: "demo", pcm: [1, 2, 3] }]);
  });

  test("only the first 10 seconds of a briefing are kept", async () => {
    const shared: Uint8Array[] = [];
    stubStt(async () => SPOKEN, { onBriefingAudio: (_uid, pcm) => shared.push(pcm) });
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    for (let frame = 0; frame < 101; frame++) {
      await client.session.receiveAudio(new Uint8Array(3_201).fill(frame % 256));
    }
    await client.receive({ type: "audio_stop" });

    expect(shared.map((pcm) => pcm.byteLength)).toEqual([BRIEFING_AUDIO_LIMIT_BYTES]);
    expect(shared[0]?.at(-1)).toBe(99);
  });

  test("a cancelled, failed, or abandoned recording shares no audio", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const shared = briefingAudio(() => Promise.reject(new Error("Deepgram down")));
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_cancel" });
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_stop" });
    await client.receive({ type: "audio_start" });
    hub.disconnect(client.session);

    expect(shared).toEqual([]);
    logged.mockRestore();
  });

  test("a briefing audio handler that throws does not stop the reply", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubStt(async () => SPOKEN, {
      onBriefingAudio: () => {
        throw new Error("enrollment failed");
      },
    });
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.session.receiveAudio(FRAME);
    await client.receive({ type: "audio_stop" });

    expect(client.sent).toEqual([
      { type: "transcript", text: SPOKEN, final: true },
      { type: "error", code: "bad_message", message: "Did not catch that" },
    ]);
    expect(logged).toHaveBeenCalledWith("[relay] briefing audio handler failed", expect.any(Error));
    logged.mockRestore();
  });

  test("disposing the session aborts an open stream", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    hub.disconnect(client.session);

    expect(streams.map((stream) => stream.aborted)).toEqual([true]);
  });
});

describe("session live conversation", () => {
  const LISTENING: ServerMessage = {
    type: "live_state",
    state: "listening",
    conversationId: "id_1",
  };
  const ENDED: ServerMessage = { type: "live_state", state: "ended", conversationId: "id_1" };
  const TOO_SHORT: ServerMessage = {
    type: "error",
    code: "bad_message",
    message: "Too short to debrief",
  };

  function scriptLive(...segments: ScriptedSegment[]) {
    services.fakes.stt?.scriptLive(segments);
  }

  test("live_start replies listening, frames become heard messages, live_stop replies ended", async () => {
    scriptLive(
      { afterFrames: 1, speaker: 0, text: "Hi Tim", final: false, turnEnd: false },
      { afterFrames: 2, speaker: 0, text: "Hi Tim, I'm Om.", final: true, turnEnd: true },
      { afterFrames: 3, speaker: 1, text: "Hello.", final: true, turnEnd: true },
    );
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    for (let frame = 0; frame < 3; frame++) await client.session.receiveAudio(FRAME);
    await client.receive({ type: "live_stop" });
    await client.receive({ type: "live_stop" });

    expect(client.sent).toEqual([
      LISTENING,
      { type: "heard", speaker: "unknown", text: "Hi Tim", final: false },
      { type: "heard", speaker: "unknown", text: "Hi Tim, I'm Om.", final: true },
      { type: "heard", speaker: "unknown", text: "Hello.", final: true },
      ENDED,
      TOO_SHORT,
      { type: "error", code: "bad_message", message: "No conversation" },
    ]);
  });

  function recordLiveWrites(): Array<[number, SpeakerRole]> {
    const writes: Array<[number, SpeakerRole]> = [];
    const { live } = sessionDeps(services, execution);
    useDeps({
      live: {
        ...live,
        write: (uid, pcm, role) => {
          writes.push([pcm.byteLength, role]);
          live.write(uid, pcm, role);
        },
      },
    });
    return writes;
  }

  test("a role-tagged live_start strips each frame's role byte and passes the role on", async () => {
    scriptLive({ afterFrames: 2, speaker: 0, text: "Why Copilot?", final: true, turnEnd: true });
    const writes = recordLiveWrites();
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null, roleTagged: true });
    await client.session.receiveAudio(tagFrame("other", FRAME));
    await client.session.receiveAudio(tagFrame("other", FRAME));
    await vi.advanceTimersByTimeAsync(1_500);

    expect(writes).toEqual([
      [3200, "other"],
      [3200, "other"],
    ]);
    expect(client.sent.slice(-2)).toEqual([
      { type: "heard", speaker: "them", text: "Why Copilot?", final: true },
      { type: "no_cue" },
    ]);
  });

  test("a live_start without roleTagged passes every byte on as audio of unknown role", async () => {
    const writes = recordLiveWrites();
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    await client.session.receiveAudio(tagFrame("self", FRAME));

    expect(writes).toEqual([[3201, "unknown"]]);
  });

  test("a conversation takes audio past the 60-second cap of a command", async () => {
    scriptLive({ afterFrames: 700, speaker: 0, text: "Still here.", final: true, turnEnd: true });
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    for (let frame = 0; frame < 700; frame++) await client.session.receiveAudio(FRAME);

    expect(client.sent.at(-1)).toEqual({
      type: "heard",
      speaker: "unknown",
      text: "Still here.",
      final: true,
    });
  });

  test("audio_start and audio_stop during a conversation are refused and it goes on", async () => {
    scriptLive({ afterFrames: 1, speaker: 0, text: "Hi.", final: true, turnEnd: true });
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    await client.receive({ type: "audio_start" });
    await client.receive({ type: "audio_stop" });
    await client.session.receiveAudio(FRAME);

    expect(client.sent).toEqual([
      LISTENING,
      { type: "error", code: "bad_message", message: "Finish the conversation first" },
      { type: "error", code: "bad_message", message: "Not recording" },
      { type: "heard", speaker: "unknown", text: "Hi.", final: true },
    ]);
  });

  test("live_start while a command is recording aborts the recording", async () => {
    const streams = stubStt();
    const client = await readySession();
    await client.receive({ type: "audio_start" });
    await client.receive({ type: "live_start", briefId: null });
    await client.receive({ type: "audio_stop" });

    expect(streams.map((stream) => stream.aborted)).toEqual([true]);
    expect(client.sent).toEqual([
      LISTENING,
      { type: "error", code: "bad_message", message: "Not recording" },
    ]);
  });

  test("a second live_start on the same socket resumes the same conversation", async () => {
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    await client.receive({ type: "live_start", briefId: null });
    expect(client.sent).toEqual([LISTENING, LISTENING]);
  });

  test("closing the socket keeps the conversation for the next socket to resume", async () => {
    const first = await readySession();
    await first.receive({ type: "live_start", briefId: null });
    hub.disconnect(first.session);
    scriptLive({ afterFrames: 1, speaker: 0, text: "Still here.", final: true, turnEnd: true });
    const second = await readySession();
    await second.receive({ type: "live_start", briefId: null });
    await second.session.receiveAudio(FRAME);
    await second.receive({ type: "live_stop" });

    expect(first.sent).toEqual([LISTENING]);
    expect(second.sent).toEqual([
      LISTENING,
      { type: "heard", speaker: "unknown", text: "Still here.", final: true },
      ENDED,
      TOO_SHORT,
    ]);
  });

  test("the other person's question gets a cue from the brief after its heard", async () => {
    const client = await readySession();
    await client.receive({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
    await vi.advanceTimersByTimeAsync(0);
    const brief = client.sent.at(-1);
    if (brief?.type !== "brief") throw new Error(`expected a brief, got ${brief?.type}`);
    client.sent.length = 0;
    scriptLive(
      { afterFrames: 1, speaker: 0, text: "Hi Tim, I'm Om.", final: true, turnEnd: true },
      { afterFrames: 2, speaker: 1, text: "What have you built?", final: true, turnEnd: true },
    );
    await client.receive({ type: "live_start", briefId: brief.brief.id });
    await client.session.receiveAudio(FRAME);
    await client.session.receiveAudio(FRAME);
    await vi.advanceTimersByTimeAsync(250);

    expect(client.sent.slice(1)).toEqual([
      { type: "heard", speaker: "unknown", text: "Hi Tim, I'm Om.", final: true },
      { type: "heard", speaker: "unknown", text: "What have you built?", final: true },
      { type: "heard", speaker: "them", text: "What have you built?", final: true },
      {
        type: "cue",
        cue: {
          id: "id_3",
          kind: "say",
          text: "Computer science student at University",
        },
      },
    ]);
  });

  test("a conversation that ends by itself tells the session, which can record again", async () => {
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await client.receive({ type: "audio_start" });
    await client.receive({ type: "live_stop" });

    expect(client.sent).toEqual([
      LISTENING,
      ENDED,
      TOO_SHORT,
      { type: "error", code: "bad_message", message: "No conversation" },
    ]);
  });
});

describe("session debrief", () => {
  const CONVERSATION: ScriptedSegment[] = [
    {
      afterFrames: 1,
      speaker: 0,
      text: "Hi Tim, I'm Om. I built StudyLoop, a study planner with 1,200 weekly users today.",
      final: true,
      turnEnd: true,
    },
    {
      afterFrames: 2,
      speaker: 1,
      text: "Nice to meet you. Send me the App Store link and I'll pass it to our team.",
      final: true,
      turnEnd: true,
    },
  ];

  async function briefed(client: Awaited<ReturnType<typeof readySession>>) {
    await client.receive({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
    await vi.advanceTimersByTimeAsync(0);
    const brief = client.sent.at(-1);
    if (brief?.type !== "brief") throw new Error(`expected a brief, got ${brief?.type}`);
    client.sent.length = 0;
    return brief.brief;
  }

  async function talk(client: Awaited<ReturnType<typeof readySession>>, briefId: string | null) {
    services.fakes.stt?.scriptLive(CONVERSATION);
    await client.receive({ type: "live_start", briefId });
    for (let frame = 0; frame < CONVERSATION.length; frame++) {
      await client.session.receiveAudio(FRAME);
      await vi.advanceTimersByTimeAsync(250);
    }
    const started = client.sent[0];
    if (started?.type !== "live_state") throw new Error("no live_state");
    client.sent.length = 0;
    return started.conversationId;
  }

  test("live_stop replies ended, then the debrief and its plan arrive", async () => {
    const client = await readySession();
    const brief = await briefed(client);
    const conversationId = await talk(client, brief.id);
    await client.receive({ type: "live_stop" });
    await vi.advanceTimersByTimeAsync(0);

    expect(client.sent).toEqual([
      { type: "live_state", state: "ended", conversationId },
      {
        type: "debrief",
        debrief: {
          conversationId,
          outcome: "unclear",
          recap: "Talked with Tim Cook for 1 minute about an internship.",
          wentWell: [],
          improve: [],
          commitments: [
            { owner: "them", text: "Send me the App Store link and I'll pass it to our team." },
          ],
          nextStep: "",
          lessons: [],
        },
        plan: {
          id: "id_3",
          kind: "DEBRIEF",
          title: "Debrief: Tim",
          items: [
            {
              id: "save_conversation",
              enabled: true,
              action: { kind: "NOTION_SAVE_CONVERSATION", title: "Tim Cook - an internship" },
            },
            {
              id: "update_person",
              enabled: true,
              action: { kind: "NOTION_UPDATE_PERSON", name: "Tim Cook" },
            },
          ],
        },
      },
    ]);
  });

  test("a conversation that ends by itself is debriefed after its ended state", async () => {
    const client = await readySession();
    const conversationId = await talk(client, null);
    await vi.advanceTimersByTimeAsync(30 * 60_000);

    expect(client.sent.map((message) => message.type)).toEqual(["live_state", "debrief"]);
    const debrief = client.sent[1];
    expect(debrief?.type === "debrief" && debrief.debrief.recap).toBe(
      "Talked with them for 1 minute about no stated goal.",
    );
    expect(client.sent[0]).toEqual({ type: "live_state", state: "ended", conversationId });
  });

  test("a debrief that lands after the socket closed arrives once, on the next hello after its snapshot", async () => {
    const client = await readySession();
    await talk(client, null);
    services.fakes.research?.set({ delayMs: 1_000 });
    await client.receive({ type: "live_stop" });
    hub.disconnect(client.session);
    await vi.advanceTimersByTimeAsync(1_000);

    const next = connect();
    await next.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    expect(next.sent.map((message) => message.type)).toEqual(["snapshot", "debrief"]);
    const again = connect();
    await again.receive({ type: "hello", protocol: 1, deviceToken: DEMO_TOKEN });
    expect(again.sent.map((message) => message.type)).toEqual(["snapshot"]);
    expect(client.sent.map((message) => message.type)).toEqual(["live_state"]);
  });

  test("discard drops the debrief plan, so a later execute is not_found", async () => {
    const client = await readySession();
    await talk(client, null);
    await client.receive({ type: "live_stop" });
    await vi.advanceTimersByTimeAsync(0);
    const debrief = client.sent.at(-1);
    if (debrief?.type !== "debrief") throw new Error("no debrief");
    const planId = debrief.plan.id;
    expect(services.debriefs.pending("demo", planId)).not.toBeNull();
    client.sent.length = 0;

    await client.receive({ type: "discard", planId });
    await client.receive({ type: "execute", planId, itemIds: ["save_conversation"] });
    expect(services.debriefs.pending("demo", planId)).toBeNull();
    expect(client.sent).toEqual([
      { type: "error", code: "not_found", message: `No plan "${planId}"` },
    ]);
  });
});

describe("sttHints", () => {
  const contact = (name: string, company: string) => ({ ...ELENA, id: name, name, company });

  test("lists names, then companies, without duplicates", () => {
    expect(
      sttHints([
        contact("Elena Volkova", "TonX"),
        contact("Boris Ivanov", " TonX "),
        contact("Maya", "Maya"),
      ]),
    ).toEqual(["Elena Volkova", "Boris Ivanov", "Maya", "TonX"]);
  });

  test("keeps at most 50 hints, names first", () => {
    const many = Array.from({ length: 60 }, (_, n) => contact(`Person ${n}`, "Acme"));
    const hints = sttHints(many);
    expect(hints.length).toBe(50);
    expect(hints.at(-1)).toBe("Person 49");
  });
});

describe("session execute", () => {
  test("execute replies executed, then pushes a snapshot", async () => {
    const client = await readySession();
    services.plans.save({ uid: "demo", plan: SAVED_PLAN });
    await client.receive({ type: "execute", planId: "p_saved", itemIds: ["save_conversation"] });

    expect(client.sent).toEqual([
      {
        type: "executed",
        planId: "p_saved",
        results: [{ itemId: "save_conversation", ok: false, detail: "Debrief expired" }],
      },
      {
        type: "snapshot",
        radar: {
          nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
          recent: [],
          staged: [],
        },
      },
    ]);
  });
});

describe("hub", () => {
  const PUSHED: ServerMessage = { type: "error", code: "upstream_failed", message: "ping" };

  test("push reaches only ready sessions of the target uid", async () => {
    const first = await readySession();
    const second = await readySession();
    const other = await readySession(OTHER_TOKEN);
    const pending = connect();

    expect(hub.push("demo", PUSHED)).toBe(2);
    expect(first.sent).toEqual([PUSHED]);
    expect(second.sent).toEqual([PUSHED]);
    expect(other.sent).toEqual([]);
    expect(pending.sent).toEqual([]);
  });

  test("a disconnected session receives no more pushes", async () => {
    const first = await readySession();
    const second = await readySession();
    hub.disconnect(first.session);
    expect(hub.push("demo", PUSHED)).toBe(1);
    expect(first.sent).toEqual([]);
    expect(second.sent).toEqual([PUSHED]);
  });

  test("push to a uid with no sessions delivers nothing", () => {
    expect(hub.push("nobody", PUSHED)).toBe(0);
  });

  test("refreshRadar rebuilds the snapshot and pushes it", async () => {
    const client = await readySession();
    services.conversations.save({
      conversationId: FIXTURE_DEBRIEF.conversationId,
      uid: "demo",
      personName: "Elena Volkova",
      company: "TonX",
      goal: "get a Demo Day slot",
      outcome: FIXTURE_DEBRIEF.outcome,
      atIso: "2026-11-25T09:30:00.000Z",
    });

    expect(await hub.refreshRadar("demo")).toBe(1);
    expect(client.sent).toEqual([
      {
        type: "snapshot",
        radar: {
          nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
          recent: [
            {
              conversationId: "conv-elena-volkova",
              personName: "Elena Volkova",
              company: "TonX",
              goal: "get a Demo Day slot",
              outcome: "progress",
              atIso: "2026-11-25T09:30:00.000Z",
            },
          ],
          staged: [],
        },
      },
    ]);
  });
});
