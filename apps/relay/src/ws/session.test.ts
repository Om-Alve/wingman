import {
  type ClientMessage,
  encodeMessage,
  parseClientMessage,
  type ServerMessage,
} from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { seedDemo } from "../dev/seed";
import type { PlanExecution } from "../plans/execution";
import type { ScriptedSegment, SttPort } from "../ports/stt";
import { createServices, type Services } from "../services";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { wireRelay } from "../wiring";
import { Hub, sessionDeps } from "./hub";
import { type SessionDeps, sttHints } from "./session";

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
      telegram: null,
      deepgram: null,
      anthropic: null,
      openAiCompat: null,
      exa: null,
      notion: null,
      x: null,
      publicUrl: null,
      timeZone: "Asia/Dubai",
      deckUrl: null,
      researchTimeoutMs: 8_000,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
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
    await client.receive({ type: "lookup", query: "Elena" });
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
          pendingIntros: [
            {
              id: "id_1",
              personAName: "Elena Volkova",
              personBName: "Alex Chen",
              context: "G2 distribution",
              status: "PENDING_OPT_IN",
              updatedAt: "2026-11-25T10:00:00.000Z",
            },
            {
              id: "id_2",
              personAName: "Alex Chen",
              personBName: "Elena Volkova",
              context: "Demo Day slot",
              status: "PENDING_OPT_IN",
              updatedAt: "2026-11-25T10:00:00.000Z",
            },
          ],
          connectedToday: 0,
          recent: [],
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
    await client.receive({ type: "lookup", query: "Elena" });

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
      "lookup hit",
      { type: "lookup", query: "Elena from TonX" },
      [{ type: "dossier", dossier: ELENA }],
    ],
    [
      "lookup by a scanned Telegram handle",
      { type: "lookup", query: "@elena_tonx" },
      [{ type: "dossier", dossier: ELENA }],
    ],
    [
      "lookup by a scanned Telegram handle in upper case",
      { type: "lookup", query: "@ELENA_TONX" },
      [{ type: "dossier", dossier: ELENA }],
    ],
    [
      "lookup miss",
      { type: "lookup", query: "zzz" },
      [{ type: "error", code: "not_found", message: 'No match for "zzz"' }],
    ],
    ["utterance hit", { type: "utterance", text: "alex" }, [{ type: "dossier", dossier: ALEX }]],
    [
      "utterance miss",
      { type: "utterance", text: "who is that" },
      [{ type: "error", code: "not_found", message: 'No match for "that"' }],
    ],
    [
      "open_dossier hit",
      { type: "open_dossier", contactId: "alex-chen" },
      [{ type: "dossier", dossier: ALEX }],
    ],
    [
      "open_dossier miss",
      { type: "open_dossier", contactId: "nobody" },
      [{ type: "error", code: "not_found", message: 'No contact with id "nobody"' }],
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
      "cue_request with no conversation",
      { type: "cue_request" },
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

    await client.receive({ type: "lookup", query: "elena" });
    expect(client.sent.at(-1)).toEqual({ type: "dossier", dossier: ELENA });
  });

  test("lookups only search the session user's contacts", async () => {
    const client = await readySession(OTHER_TOKEN);
    await client.receive({ type: "lookup", query: "elena" });
    expect(client.sent).toEqual([
      { type: "error", code: "not_found", message: 'No match for "elena"' },
    ]);
  });
});

const PLAN_REPLY: ServerMessage = {
  type: "plan",
  plan: {
    id: "id_4",
    kind: "WARM_INTRO",
    title: "Intro Elena -> Alex",
    items: [
      {
        id: "tg_opt_in",
        enabled: true,
        action: {
          kind: "TG_OPT_IN",
          to: "alexchen",
          text: "Want an intro to Elena (TonX) re: Even G2 distribution?",
        },
      },
      {
        id: "notion_log",
        enabled: true,
        action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
      },
    ],
  },
};

describe("session intents", () => {
  test("an intro utterance yields the plan and discard removes it without a reply", async () => {
    const client = await readySession();
    await client.receive({
      type: "utterance",
      text: "Intro Elena to Alex about Even G2 distribution.",
    });
    expect(client.sent).toEqual([PLAN_REPLY]);
    expect(services.plans.get("demo", "id_4")?.introId).toBe("id_3");

    await client.receive({ type: "discard", planId: "id_4" });
    expect(client.sent).toEqual([PLAN_REPLY]);
    expect(services.plans.get("demo", "id_4")).toBeNull();
    expect(services.intros.get("id_3")).toBeNull();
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

    await client.receive({ type: "utterance", text: "Intro Elena to Alex" });
    await client.receive({ type: "discard", planId: "p_1" });
    await client.receive({ type: "lookup", query: "elena" });

    expect(client.sent).toEqual([FAILED, FAILED, { type: "dossier", dossier: ELENA }]);
    expect(client.closes()).toBe(0);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });

  test("replies keep frame order even when the first handler resolves last", async () => {
    const SLOW: ServerMessage = { type: "dossier", dossier: ELENA };
    const FAST: ServerMessage = { type: "dossier", dossier: ALEX };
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
        return `brief ${message.brief.person.name}`;
      case "dossier":
        return `dossier ${message.dossier.name}`;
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
  test("a brief utterance replies nothing itself, then streams progress and the brief", async () => {
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(0);
    expect(kinds(client.sent)).toEqual([
      ...SIX_STARTED,
      ...SIX_DONE,
      "writing started",
      "writing done",
      "brief Tim Cook",
    ]);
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

  test("a lookup sent during research is answered before the brief", async () => {
    services.fakes.research?.set({ delayMs: 500 });
    const client = await readySession();
    await client.receive({ type: "utterance", text: TIM_UTTERANCE });
    await vi.advanceTimersByTimeAsync(100);
    await client.receive({ type: "lookup", query: "Elena" });
    expect(kinds(client.sent)).toEqual([...SIX_STARTED, "dossier Elena Volkova"]);

    await vi.advanceTimersByTimeAsync(400);
    expect(kinds(client.sent)).toEqual([
      ...SIX_STARTED,
      "dossier Elena Volkova",
      ...SIX_DONE,
      "writing started",
      "writing done",
      "brief Tim Cook",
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
      "brief Elena Volkova",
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

const FRAME = new Uint8Array(3200);
const SPOKEN = "Intro Elena to Alex about Even G2 distribution";

type StubStream = {
  hints: string[];
  written: number[];
  aborted: boolean;
  onInterim(text: string): void;
};

function stubStt(finish: () => Promise<string> = async () => "") {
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
  useDeps({ stt: port });
  return streams;
}

describe("session audio", () => {
  test("start, frames, stop yields the interim, the final transcript, then the plan", async () => {
    services.fakes.stt?.script([SPOKEN]);
    const client = await readySession();

    const sending = [
      client.receive({ type: "audio_start" }),
      ...Array.from({ length: 12 }, () => client.session.receiveAudio(FRAME)),
      client.receive({ type: "audio_stop" }),
    ];
    await Promise.all(sending);

    expect(client.sent).toEqual([
      { type: "transcript", text: "Intro", final: false },
      { type: "transcript", text: SPOKEN, final: true },
      PLAN_REPLY,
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
    conversationId: "id_3",
  };
  const ENDED: ServerMessage = { type: "live_state", state: "ended", conversationId: "id_3" };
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
      { type: "heard", speaker: "me", text: "Hi Tim", final: false },
      { type: "heard", speaker: "me", text: "Hi Tim, I'm Om.", final: true },
      { type: "heard", speaker: "them", text: "Hello.", final: true },
      ENDED,
      TOO_SHORT,
      { type: "error", code: "bad_message", message: "No conversation" },
    ]);
  });

  test("a conversation takes audio past the 60-second cap of a command", async () => {
    scriptLive({ afterFrames: 700, speaker: 0, text: "Still here.", final: true, turnEnd: true });
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    for (let frame = 0; frame < 700; frame++) await client.session.receiveAudio(FRAME);

    expect(client.sent.at(-1)).toEqual({
      type: "heard",
      speaker: "me",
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
      { type: "heard", speaker: "me", text: "Hi.", final: true },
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
      { type: "heard", speaker: "me", text: "Still here.", final: true },
      ENDED,
      TOO_SHORT,
    ]);
  });

  test("cue_request during a conversation pushes a cue after its empty reply", async () => {
    const client = await readySession();
    await client.receive({ type: "live_start", briefId: null });
    await client.receive({ type: "cue_request" });
    await vi.advanceTimersByTimeAsync(0);

    expect(client.sent).toEqual([
      LISTENING,
      {
        type: "cue",
        cue: { id: "id_4", kind: "say", text: "Introduce yourself and say why you came over." },
      },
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
      { type: "heard", speaker: "me", text: "Hi Tim, I'm Om.", final: true },
      { type: "heard", speaker: "them", text: "What have you built?", final: true },
      {
        type: "cue",
        cue: {
          id: "id_5",
          kind: "say",
          text: "Computer science student at the University of Dubai, graduating in June 2027.",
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
    await client.session.receiveAudio(FRAME);
    await client.session.receiveAudio(FRAME);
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
          id: "id_5",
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
            {
              id: "tg_recap",
              enabled: true,
              action: {
                kind: "TG_SELF_MESSAGE",
                text: [
                  "Debrief: Tim Cook",
                  "Outcome: Unclear",
                  "Talked with Tim Cook for 1 minute about an internship.",
                  "Promised:",
                  "- Them: Send me the App Store link and I'll pass it to our team.",
                ].join("\n"),
              },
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
  const SEEDED_PENDING = [
    {
      id: "id_1",
      personAName: "Elena Volkova",
      personBName: "Alex Chen",
      context: "G2 distribution",
      status: "PENDING_OPT_IN",
      updatedAt: "2026-11-25T10:00:00.000Z",
    },
    {
      id: "id_2",
      personAName: "Alex Chen",
      personBName: "Elena Volkova",
      context: "Demo Day slot",
      status: "PENDING_OPT_IN",
      updatedAt: "2026-11-25T10:00:00.000Z",
    },
  ] as const;

  const NEW_INTRO = {
    id: "id_3",
    personAName: "Elena Volkova",
    personBName: "Alex Chen",
    context: "Even G2 distribution",
    updatedAt: "2026-11-25T10:00:00.000Z",
  } as const;

  async function planned() {
    const client = await readySession();
    await client.receive({
      type: "utterance",
      text: "Intro Elena to Alex about Even G2 distribution.",
    });
    client.sent.length = 0;
    return client;
  }

  test("execute replies executed, then pushes the intro update and a snapshot", async () => {
    const client = await planned();
    await client.receive({ type: "execute", planId: "id_4", itemIds: ["tg_opt_in", "notion_log"] });

    expect(client.sent).toEqual([
      {
        type: "executed",
        planId: "id_4",
        results: [
          { itemId: "tg_opt_in", ok: true },
          { itemId: "notion_log", ok: true },
        ],
      },
      { type: "intro_update", intro: { ...NEW_INTRO, status: "PENDING_OPT_IN" } },
      {
        type: "snapshot",
        radar: {
          nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
          pendingIntros: [...SEEDED_PENDING, { ...NEW_INTRO, status: "PENDING_OPT_IN" }],
          connectedToday: 0,
          recent: [],
        },
      },
    ]);
  });

  test("an accept on the fake Telegram pushes the connected intro to the wearer", async () => {
    const client = await planned();
    await client.receive({ type: "execute", planId: "id_4", itemIds: ["tg_opt_in", "notion_log"] });
    client.sent.length = 0;

    expect(await services.fakes.telegram?.answer("id_3", true)).toEqual({
      reply: "Connected. I sent you both an intro.",
    });
    expect(client.sent).toEqual([
      { type: "intro_update", intro: { ...NEW_INTRO, status: "CONNECTED" } },
      {
        type: "snapshot",
        radar: {
          nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
          pendingIntros: [...SEEDED_PENDING],
          connectedToday: 1,
          recent: [],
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
    const draft = services.intros.createDraft({
      requesterUid: "demo",
      personA: ELENA,
      personB: ALEX,
      context: "Fresh",
    });
    services.intros.apply(draft.id, { type: "send" });

    expect(await hub.refreshRadar("demo")).toBe(1);
    expect(client.sent).toHaveLength(1);
    const [message] = client.sent;
    expect(
      message?.type === "snapshot" && message.radar.pendingIntros.map((i) => i.context),
    ).toEqual(["G2 distribution", "Demo Day slot", "Fresh"]);
  });
});
