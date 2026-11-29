import {
  type ClientMessage,
  encodeMessage,
  parseClientMessage,
  type ServerMessage,
} from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { createServices, type Services } from "../services";
import { type FakeDeps, fakeDeps, OFFLINE_CONFIG } from "../testing";
import { wireRelay } from "../wiring";
import type { Hub } from "./hub";

const TIM = "Tim Cook from Apple, I want an internship";

let deps: FakeDeps;
let services: Services;
let hub: Hub;

beforeEach(() => {
  vi.useFakeTimers();
  deps = fakeDeps("2026-11-29T10:00:00.000Z", { ids: ["u_ada"], tokens: ["tok_ada"] });
  services = createServices(openDatabase(":memory:"), deps, {
    ...OFFLINE_CONFIG,
    live: { ...OFFLINE_CONFIG.live, maxMinutes: 30 },
    usage: { wearer: { briefs: 1, live_seconds: 90, utterances: 3 }, total: {} },
  });
  services.pairing.signUp("Ada");
  ({ hub } = wireRelay(services));
});

afterEach(() => {
  vi.useRealTimers();
});

async function ready() {
  const sent: ServerMessage[] = [];
  const session = hub.connect({ send: (message) => sent.push(message), close: () => undefined });
  const receive = (message: ClientMessage) =>
    session.receive(parseClientMessage(encodeMessage(message)));
  await receive({ type: "hello", protocol: 1, deviceToken: "tok_ada" });
  sent.length = 0;
  return { sent, receive };
}

const types = (sent: readonly ServerMessage[]) => sent.map((message) => message.type);
const errors = (sent: readonly ServerMessage[]) =>
  sent.flatMap((message) => (message.type === "error" ? [message] : []));

describe("daily allowances over a wearer's socket", () => {
  test("a brief past the day's allowance is refused before any research starts", async () => {
    const client = await ready();
    await client.receive({ type: "utterance", text: TIM });
    await vi.advanceTimersByTimeAsync(0);
    expect(types(client.sent)).toContain("brief");
    client.sent.length = 0;

    await client.receive({ type: "utterance", text: TIM });
    await vi.advanceTimersByTimeAsync(0);
    expect(client.sent).toEqual([
      { type: "error", code: "limit_reached", message: "Daily brief limit reached" },
    ]);
    expect(services.meter.used("u_ada", "briefs")).toBe(1);
  });

  test("a staged brief past the allowance fails with the limit, not as failed research", async () => {
    services.meter.take("u_ada", "briefs", 1);
    const client = await ready();
    await client.receive({ type: "stage_brief", stageId: "s1", text: TIM });
    await vi.advanceTimersByTimeAsync(0);
    expect(client.sent).toEqual([
      { type: "stage_failed", stageId: "s1", message: "Daily brief limit reached" },
    ]);
  });

  test("each thing said or typed counts, and past the allowance it is refused", async () => {
    const client = await ready();
    for (let said = 0; said < 4; said++) {
      await client.receive({ type: "utterance", text: "the quick brown fox jumps" });
    }
    expect(errors(client.sent).at(-1)).toEqual({
      type: "error",
      code: "limit_reached",
      message: "Daily request limit reached",
    });
    expect(errors(client.sent).filter((error) => error.code === "limit_reached")).toHaveLength(1);
    expect(services.meter.used("u_ada", "utterances")).toBe(3);
  });

  test("a conversation's length counts when it ends, and one that uses up the day ends itself", async () => {
    const client = await ready();
    await client.receive({ type: "live_start", briefId: null });
    deps.advance(30_000);
    await client.receive({ type: "live_stop" });
    expect(services.meter.used("u_ada", "live_seconds")).toBe(30);

    client.sent.length = 0;
    await client.receive({ type: "live_start", briefId: null });
    expect(types(client.sent)).toEqual(["live_state"]);
    deps.advance(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.sent.filter((message) => message.type === "live_state").at(-1)).toMatchObject({
      state: "ended",
    });
    expect(services.meter.remaining("u_ada", "live_seconds")).toBe(0);

    client.sent.length = 0;
    await client.receive({ type: "live_start", briefId: null });
    expect(client.sent).toEqual([
      { type: "error", code: "limit_reached", message: "Daily live limit reached" },
    ]);
  });
});
