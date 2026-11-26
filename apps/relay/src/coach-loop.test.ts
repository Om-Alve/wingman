import { format } from "node:util";
import {
  type ClientMessage,
  encodeMessage,
  parseClientMessage,
  type ServerMessage,
} from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "./db/database";
import { seedDemo } from "./dev/seed";
import type { ScriptedSegment } from "./ports/stt";
import { createServices, type Services } from "./services";
import { fakeDeps } from "./testing";
import { wireRelay } from "./wiring";
import type { Hub } from "./ws/hub";

const TOKEN = "tok_demo";
const FRAME = new Uint8Array(3200);

const SPOKEN: ScriptedSegment[] = [
  {
    afterFrames: 1,
    speaker: 0,
    text: "Hi Tim, I'm Om. I built StudyLoop, a planner that 1,200 students open every week.",
    final: true,
    turnEnd: true,
  },
  {
    afterFrames: 2,
    speaker: 1,
    text: "Impressive retention for a side project. What would you build at Apple?",
    final: true,
    turnEnd: true,
  },
  {
    afterFrames: 3,
    speaker: 0,
    text: "Tools for students who learn to code. I'll send you the App Store link tonight.",
    final: true,
    turnEnd: true,
  },
  {
    afterFrames: 4,
    speaker: 1,
    text: "Please do, the education team would like that. I will forward it to Priya.",
    final: true,
    turnEnd: true,
  },
];

const LESSON = "Lead with the retention number before the product name.";

let services: Services;
let hub: Hub;
let logged: string[];

beforeEach(() => {
  vi.useFakeTimers();
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(format(...args));
    });
  }
  services = createServices(
    openDatabase(":memory:"),
    fakeDeps("2026-11-26T10:00:00.000Z", { tokens: [TOKEN] }),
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
      demoMeeting: true,
      briefWriter: { provider: "claude" },
    },
  );
  services.pairing.ensureUser("demo", "Demo Wearer");
  const { code } = services.pairing.issueCode("demo");
  services.pairing.redeem(code);
  seedDemo(services, "demo");
  services.fakes.telegram?.reachWearer("demo");
  services.fakes.debrief?.lessons.push(LESSON);
  ({ hub } = wireRelay(services));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// A brief, a conversation with a cue, its debrief, and every write executed.
async function fullRun(): Promise<ServerMessage[]> {
  const sent: ServerMessage[] = [];
  const session = hub.connect({ send: (message) => sent.push(message), close: () => undefined });
  const receive = (message: ClientMessage) =>
    session.receive(parseClientMessage(encodeMessage(message)));
  await receive({ type: "hello", protocol: 1, deviceToken: TOKEN });
  await receive({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
  await vi.advanceTimersByTimeAsync(0);
  const brief = sent.find((message) => message.type === "brief");
  if (brief?.type !== "brief") throw new Error("no brief");
  services.fakes.stt?.scriptLive(SPOKEN);
  await receive({ type: "live_start", briefId: brief.brief.id });
  for (let frame = 0; frame < SPOKEN.length; frame++) {
    await session.receiveAudio(FRAME);
    await vi.advanceTimersByTimeAsync(5_000);
  }
  await receive({ type: "cue_request" });
  await vi.advanceTimersByTimeAsync(0);
  await receive({ type: "live_stop" });
  await vi.advanceTimersByTimeAsync(0);
  const debrief = sent.find((message) => message.type === "debrief");
  if (debrief?.type !== "debrief") throw new Error("no debrief");
  await receive({
    type: "execute",
    planId: debrief.plan.id,
    itemIds: debrief.plan.items.map((item) => item.id),
  });
  return sent;
}

function privateTexts(sent: readonly ServerMessage[]): string[] {
  const cues = sent.flatMap((message) => (message.type === "cue" ? [message.cue.text] : []));
  const debriefs = sent.flatMap((message) =>
    message.type === "debrief"
      ? [
          message.debrief.recap,
          ...message.debrief.wentWell,
          ...message.debrief.improve,
          ...message.debrief.commitments.map((commitment) => commitment.text),
          message.debrief.nextStep,
          ...message.debrief.lessons,
        ].filter((text) => text !== "")
      : [],
  );
  return [...SPOKEN.map((segment) => segment.text), ...cues, ...debriefs];
}

describe("privacy", () => {
  test("no console method ever prints the transcript, a cue, or the debrief", async () => {
    const sent = await fullRun();
    const executed = sent.find((message) => message.type === "executed");
    expect(executed?.type === "executed" && executed.results.every((result) => result.ok)).toBe(
      true,
    );
    expect(sent.filter((message) => message.type === "cue").length).toBeGreaterThan(0);
    const texts = privateTexts(sent);
    expect(texts).toContain(LESSON);
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.filter((line) => texts.some((text) => line.includes(text)))).toEqual([]);
  });

  test("after a full run no table holds any transcript text", async () => {
    await fullRun();
    expect(services.fakes.crm?.conversations[0]?.turns.map((turn) => turn.text)).toEqual(
      SPOKEN.map((segment) => segment.text),
    );
    const tables = services.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    expect(tables).toContain("conversations");
    const cells = tables.flatMap((table) =>
      services.db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .flatMap((row) => Object.values(row).map(String)),
    );
    expect(cells.some((cell) => cell.includes("Tim Cook - an internship"))).toBe(true);
    const leaks = SPOKEN.flatMap((segment) =>
      cells.filter((cell) => cell.includes(segment.text)).map((cell) => [segment.text, cell]),
    );
    expect(leaks).toEqual([]);
  });
});

describe("playbook loop", () => {
  test("a lesson saved from one conversation is in the next brief, for a different person", async () => {
    const sent = await fullRun();
    const executed = sent.find((message) => message.type === "executed");
    expect(
      executed?.type === "executed" && executed.results.map((result) => result.itemId),
    ).toEqual(["save_conversation", "update_person", "add_lessons", "tg_recap"]);

    const next: ServerMessage[] = [];
    const session = hub.connect({ send: (message) => next.push(message), close: () => undefined });
    await session.receive(
      parseClientMessage(encodeMessage({ type: "hello", protocol: 1, deviceToken: TOKEN })),
    );
    await session.receive(
      parseClientMessage(
        encodeMessage({
          type: "utterance",
          text: "Elena Volkova from TonX, I want a Demo Day slot",
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    const brief = next.find((message) => message.type === "brief");
    expect(brief?.type === "brief" && brief.brief.lessons).toEqual([
      LESSON,
      "Lead with something you built, not your resume.",
    ]);
  });
});
