import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { createScriptedStt, type LiveSegment } from "./stt";
import {
  createDeepgramFluxStt,
  type DeepgramFluxOptions,
  fluxListenUrl,
  isFluxModel,
} from "./stt-deepgram-flux";

type Received = number[] | string;

type Upstream = {
  url: string;
  socket: WebSocket;
  request: IncomingMessage;
  received: Received[];
  closed: Promise<void>;
};

type Behaviour = (upstream: Upstream, message: Received) => void;

let servers: WebSocketServer[] = [];

afterEach(async () => {
  for (const server of servers) {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
  servers = [];
});

async function startUpstream(
  behaviour: Behaviour = () => undefined,
  { rejectWith, greet = true }: { rejectWith?: number; greet?: boolean } = {},
) {
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: (_info, done) =>
      rejectWith === undefined ? done(true) : done(false, rejectWith),
  });
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("expected a TCP address");

  const connections: Upstream[] = [];
  server.on("connection", (socket, request) => {
    const upstream: Upstream = {
      url: request.url ?? "",
      socket,
      request,
      received: [],
      closed: new Promise((resolve) => socket.once("close", () => resolve())),
    };
    connections.push(upstream);
    if (greet) socket.send(CONNECTED);
    socket.on("message", (data, isBinary) => {
      const message: Received = isBinary
        ? Array.from(data as Buffer)
        : (data as Buffer).toString("utf8");
      upstream.received.push(message);
      behaviour(upstream, message);
    });
  });

  return {
    url: `ws://127.0.0.1:${address.port}/v2/listen`,
    async connection(): Promise<Upstream> {
      await until(() => connections.length > 0);
      const [first] = connections;
      if (first === undefined) throw new Error("no connection");
      return first;
    },
  };
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met within 2 seconds");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const CONNECTED = JSON.stringify({
  type: "Connected",
  request_id: "5f3a1c2e-0000-4000-8000-000000000001",
  sequence_id: 0,
});

const CLOSE_STREAM = '{"type":"CloseStream"}';

type FluxEvent = "StartOfTurn" | "Update" | "EagerEndOfTurn" | "TurnResumed" | "EndOfTurn";

let sequence = 1;

// Each word lasts 0.3 seconds and starts 0.4 seconds after the one before.
function turnInfo(
  event: FluxEvent,
  transcript: string,
  { timed = true, window }: { timed?: boolean; window?: [string, string] } = {},
): string {
  const words = transcript
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word, index) => ({
      word,
      confidence: 0.94,
      ...(timed ? { start: index * 0.4, end: index * 0.4 + 0.3 } : {}),
    }));
  return JSON.stringify({
    type: "TurnInfo",
    request_id: "5f3a1c2e-0000-4000-8000-000000000001",
    sequence_id: sequence++,
    event,
    turn_index: 0,
    audio_window_start: window?.[0] ?? "0.0",
    audio_window_end: window?.[1] ?? "2.0",
    transcript,
    words,
    end_of_turn_confidence: event === "EndOfTurn" ? 0.82 : 0.4,
    ...(event === "EndOfTurn" ? { trigger: "model" } : {}),
  });
}

// The span turnInfo gives the words from index first to index last.
const spoken = (first: number, last: number) => ({
  startSec: first * 0.4,
  endSec: last * 0.4 + 0.3,
});

function closeAfter(...messages: string[]): Behaviour {
  return ({ socket }, message) => {
    if (message !== CLOSE_STREAM) return;
    for (const text of messages) socket.send(text);
    socket.close(1000);
  };
}

// Replies to the first audio frame with the given upstream messages.
function replyToAudio(...messages: string[]): Behaviour {
  return ({ socket, received }, message) => {
    if (typeof message === "string" || received.length !== 1) return;
    for (const text of messages) socket.send(text);
  };
}

function openLive(
  url: string,
  { hints = [], ...options }: Partial<DeepgramFluxOptions> & { hints?: string[] } = {},
) {
  const segments: LiveSegment[] = [];
  const errors: string[] = [];
  const stream = createDeepgramFluxStt(
    { apiKey: "dg_test_key", model: "flux-general-en", url, closeTimeoutMs: 100, ...options },
    createScriptedStt(),
  ).openLive({
    hints,
    onSegment: (segment) => segments.push(segment),
    onError: (error) => errors.push(error.message),
  });
  return { stream, segments, errors };
}

const FLUX_QUERY =
  "model=flux-general-en&encoding=linear16&sample_rate=16000&eot_threshold=0.7&eager_eot_threshold=0.5&eot_timeout_ms=3000";

describe("Deepgram Flux listen URL", () => {
  test.each([
    [
      "the defaults with each hint as a keyterm and usage redacted",
      { model: "flux-general-en", eotThreshold: 0.7, eagerEotThreshold: 0.5, eotTimeoutMs: 3000 },
      ["Tim Cook", "Apple"],
      `wss://api.deepgram.com/v2/listen?${FLUX_QUERY}&keyterm=Tim+Cook&keyterm=Apple&redact_usage=true`,
    ],
    [
      "set thresholds and no hints",
      {
        model: "flux-general-multi",
        eotThreshold: 0.8,
        eagerEotThreshold: 0.4,
        eotTimeoutMs: 1500,
      },
      [],
      "wss://api.deepgram.com/v2/listen?model=flux-general-multi&encoding=linear16&sample_rate=16000&eot_threshold=0.8&eager_eot_threshold=0.4&eot_timeout_ms=1500",
    ],
  ])("%s", (_label, parameters, hints, expected) => {
    expect(fluxListenUrl("wss://api.deepgram.com/v2/listen", parameters, hints)).toBe(expected);
  });

  test.each([
    ["flux-general-en", true],
    ["flux-general-multi", true],
    ["nova-3", false],
    ["fluxion", false],
  ])("%s is a Flux model: %s", (model, flux) => {
    expect(isFluxModel(model)).toBe(flux);
  });
});

describe("Deepgram Flux live stream", () => {
  test("connects to /v2/listen with the Authorization header and the literal query", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { hints: ["Tim Cook", "Apple"] });
    const connection = await upstream.connection();

    expect(connection.request.headers.authorization).toBe("Token dg_test_key");
    expect(connection.url).toBe(
      `/v2/listen?${FLUX_QUERY}&keyterm=Tim+Cook&keyterm=Apple&redact_usage=true`,
    );
    await stream.close();
  });

  test("Update, EagerEndOfTurn, TurnResumed, and EndOfTurn become segments of the whole turn so far", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        turnInfo("StartOfTurn", ""),
        turnInfo("Update", "So what"),
        turnInfo("EagerEndOfTurn", "So what brings you here?"),
        turnInfo("TurnResumed", "So what brings you here? And"),
        turnInfo("Update", "So what brings you here? And why now?"),
        turnInfo("EagerEndOfTurn", "So what brings you here? And why now?"),
        turnInfo("EndOfTurn", "So what brings you here? And why now?"),
      ),
    );
    const { stream, segments, errors } = openLive(upstream.url);
    stream.write(new Uint8Array(2_560));
    await until(() => segments.length === 6);

    const turn = "So what brings you here? And why now?";
    expect(segments).toEqual([
      { speaker: null, text: "So what", final: false, turnEnd: false, span: spoken(0, 1) },
      {
        speaker: null,
        text: "So what brings you here?",
        final: false,
        turnEnd: false,
        eagerTurnEnd: true,
        span: spoken(0, 4),
      },
      {
        speaker: null,
        text: "So what brings you here? And",
        final: false,
        turnEnd: false,
        turnResumed: true,
        span: spoken(0, 5),
      },
      { speaker: null, text: turn, final: false, turnEnd: false, span: spoken(0, 7) },
      {
        speaker: null,
        text: turn,
        final: false,
        turnEnd: false,
        eagerTurnEnd: true,
        span: spoken(0, 7),
      },
      { speaker: null, text: turn, final: true, turnEnd: true, span: spoken(0, 7) },
    ]);
    expect(errors).toEqual([]);
    await stream.close();
  });

  test("words without times take the span of the audio window, and unknown events are ignored", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        JSON.stringify({ type: "TurnInfo", event: "Thinking", transcript: "hm", words: [] }),
        JSON.stringify({ type: "Warning", code: "UNKNOWN_PARAMETER", description: "ignored" }),
        turnInfo("EndOfTurn", "Right.", { timed: false, window: ["1.5", "2.25"] }),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(2_560));
    await until(() => segments.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(segments).toEqual([
      {
        speaker: null,
        text: "Right.",
        final: true,
        turnEnd: true,
        span: { startSec: 1.5, endSec: 2.25 },
      },
    ]);
    await stream.close();
  });

  test("frames written before open arrive first, in order", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url);
    stream.write(Uint8Array.of(1, 2));
    stream.write(Uint8Array.of(3));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 2);
    stream.write(Uint8Array.of(4));
    await until(() => connection.received.length === 3);

    expect(connection.received).toEqual([[1, 2], [3], [4]]);
    await stream.close();
  });

  test("an idle stream sends 80 ms of silence, since Flux has no KeepAlive message", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { keepAliveMs: 20 });
    const connection = await upstream.connection();
    await until(() => connection.received.length > 0);

    expect(connection.received[0]).toEqual(Array.from(new Uint8Array(2_560)));
    expect(connection.received).not.toContain('{"type":"KeepAlive"}');
    await stream.close();
  });

  test("close sends CloseStream, receives the last turn, and resolves with no error", async () => {
    const upstream = await startUpstream(closeAfter(turnInfo("EndOfTurn", "Thanks.")));
    const { stream, segments, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 1);
    await stream.close();

    expect(connection.received).toEqual([[1], CLOSE_STREAM]);
    expect(segments).toEqual([
      { speaker: null, text: "Thanks.", final: true, turnEnd: true, span: spoken(0, 0) },
    ]);
    expect(errors).toEqual([]);
  });

  test("close before open sends the buffered frames, then CloseStream", async () => {
    const upstream = await startUpstream(closeAfter());
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const closed = stream.close();
    stream.write(Uint8Array.of(2));
    await closed;

    expect((await upstream.connection()).received).toEqual([[1], CLOSE_STREAM]);
    expect(errors).toEqual([]);
  });

  test("close resolves after the close timeout when the upstream never closes", async () => {
    const upstream = await startUpstream();
    const { stream, errors } = openLive(upstream.url, { closeTimeoutMs: 50 });
    const connection = await upstream.connection();
    await until(() => connection.socket.readyState === connection.socket.OPEN);
    const startedAt = Date.now();
    await stream.close();

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
    await connection.closed;
    expect(connection.received).toEqual([CLOSE_STREAM]);
    expect(errors).toEqual([]);
  });

  test.each([
    [
      "an Error message",
      { type: "Error", sequence_id: 3, code: "INTERNAL_SERVER_ERROR", description: "Busy" },
      "Deepgram Flux: Busy",
    ],
    [
      "a FatalError message with only a code",
      { type: "FatalError", sequence_id: 3, code: "INVALID_AUDIO" },
      "Deepgram Flux: INVALID_AUDIO",
    ],
  ])("%s calls onError once and drops later frames", async (_label, error, expected) => {
    const upstream = await startUpstream(({ socket }) => socket.send(JSON.stringify(error)));
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await connection.closed;
    stream.write(Uint8Array.of(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual([expected]);
    expect(connection.received).toEqual([[1]]);
  });

  test("an unexpected upstream close calls onError once", async () => {
    const upstream = await startUpstream(({ socket }) => socket.close(1011));
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    await (await upstream.connection()).closed;
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Deepgram Flux: connection closed (1011)"]);
    await stream.close();
  });

  test("a refused connection calls onError once", async () => {
    const upstream = await startUpstream(undefined, { rejectWith: 401 });
    const { errors } = openLive(upstream.url);
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Deepgram Flux: Unexpected server response: 401"]);
  });
});

describe("Deepgram Flux command stream", () => {
  test("open uses the command recogniser it was given", async () => {
    const command = createScriptedStt();
    command.script(["what is next"]);
    const interims: string[] = [];
    const stt = createDeepgramFluxStt({ apiKey: "dg_test_key", model: "flux-general-en" }, command);
    const stream = stt.open({ hints: [], onInterim: (text) => interims.push(text) });
    stream.write(new Uint8Array(640));

    expect(await stream.finish()).toBe("what is next");
    expect(interims).toEqual(["what"]);
    expect(command.lastFinished()).toEqual({ frames: 1, bytes: 640 });
  });
});
