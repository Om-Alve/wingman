import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ClientMessage,
  encodeMessage,
  parseClientMessage,
  type ServerMessage,
} from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import type { LiveSegment, ScriptedSegment, SttPort } from "../ports/stt";
import { createServices } from "../services";
import { fakeDeps, OFFLINE_CONFIG } from "../testing";
import { wireRelay } from "../wiring";
import { seedDemo } from "./seed";
import { createTracedLiveService, type Trace, tracedStt } from "./trace";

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
];

type Line = { t: number; type: string } & Record<string, unknown>;

let dir = "";
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), "trace-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function recorder(): { trace: Trace; lines: Line[] } {
  const lines: Line[] = [];
  return { lines, trace: (type, fields = {}) => lines.push({ t: 0, type, ...fields }) };
}

describe("a relay with a trace file", () => {
  test("writes what was heard, each cue shown, and the settled turns of a conversation", async () => {
    const file = join(dir, "nested", "trace.jsonl");
    const services = createServices(
      openDatabase(":memory:"),
      fakeDeps("2026-11-26T10:00:00.000Z", { tokens: [TOKEN] }),
      { ...OFFLINE_CONFIG, traceFile: file },
    );
    services.pairing.ensureUser("demo", "Demo Wearer");
    services.pairing.redeem(services.pairing.issueCode("demo").code);
    seedDemo(services, "demo");
    const { hub } = wireRelay(services);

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
    await receive({ type: "live_stop" });
    await vi.advanceTimersByTimeAsync(0);

    const lines: Line[] = readFileSync(file, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const of = (type: string) => lines.filter((line) => line.type === type);

    expect(lines[0]).toEqual({ t: 0, type: "trace", startedAt: "2026-11-26T10:00:00.000Z" });
    expect(of("start")[0]?.brief).toMatchObject({ id: brief.brief.id });
    expect(of("segment").map((line) => line.text)).toEqual(SPOKEN.map((segment) => segment.text));

    const shown = sent.filter((message) => message.type === "cue");
    expect(shown.length).toBeGreaterThan(0);
    const lens = of("lens").map((line) => line.message as ServerMessage);
    expect(lens.filter((message) => message.type === "cue")).toEqual(shown);
    expect(lens.filter((message) => message.type === "heard")).toEqual(
      sent.filter((message) => message.type === "heard"),
    );

    expect(of("ended")[0]?.turns).toMatchObject([
      { speaker: "me", text: SPOKEN[0]?.text },
      { speaker: "them", text: SPOKEN[1]?.text },
    ]);
  });
});

describe("tracedStt", () => {
  test("traces the text of a spoken command and hands it on", async () => {
    const { trace, lines } = recorder();
    const stt: SttPort = {
      open: () => ({
        write: () => undefined,
        abort: () => undefined,
        finish: async () => "Tim Cook from Apple, I want an internship",
      }),
      openLive: () => {
        throw new Error("not used");
      },
    };
    const stream = tracedStt(stt, trace).open({ hints: [], onInterim: () => undefined });
    expect(await stream.finish()).toBe("Tim Cook from Apple, I want an internship");
    expect(lines).toEqual([
      { t: 0, type: "command", text: "Tim Cook from Apple, I want an internship" },
    ]);
  });
});

describe("createTracedLiveService", () => {
  test("a detached session gets nothing more, as with the plain service", async () => {
    const { trace, lines } = recorder();
    let hear: (segment: LiveSegment) => void = () => undefined;
    const live = createTracedLiveService(
      {
        stt: {
          open: () => {
            throw new Error("not used");
          },
          openLive({ onSegment }) {
            hear = onSegment;
            return { write: () => undefined, close: async () => undefined };
          },
        },
        llm: { cue: () => new Promise(() => undefined) },
        profile: { wearerProfile: async () => null },
        briefs: { get: () => null },
        contacts: { listAll: () => [] },
        wearerName: () => "Om Alve",
        newId: () => "conv-1",
        nowMs: () => Date.now(),
        config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      },
      trace,
    );
    const sent: ServerMessage[] = [];
    const sink = { send: (message: ServerMessage) => sent.push(message) };
    live.start("u1", null, sink);
    live.write("u1", FRAME, "unknown");
    await vi.advanceTimersByTimeAsync(2_000);
    hear({ speaker: 1, text: "What have you built?", final: true, turnEnd: true });
    const shown = () => lines.filter((line) => line.type === "lens").map((line) => line.message);
    const before = [...sent];
    expect(before.length).toBeGreaterThan(0);
    expect(shown()).toEqual(before);

    live.detach("u1", sink);
    hear({ speaker: 1, text: "Are you still there?", final: true, turnEnd: true });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(sent).toEqual(before);
    expect(shown()).toEqual(before);
  });
});
