import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import type { LiveSegment } from "./stt";
import { createSonioxStt, type SonioxOptions, sonioxStartRequest, speakerOf } from "./stt-soniox";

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
  { rejectWith }: { rejectWith?: number } = {},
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
    socket.on("message", (data, isBinary) => {
      const message: Received = isBinary
        ? Array.from(data as Buffer)
        : (data as Buffer).toString("utf8");
      upstream.received.push(message);
      behaviour(upstream, message);
    });
  });

  return {
    url: `ws://127.0.0.1:${address.port}/transcribe-websocket`,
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

// [text, final, speaker, start ms]; each token lasts 200 ms.
type Tok = [text: string, final: boolean, speaker?: string, startMs?: number];

function response(tokens: readonly Tok[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    tokens: tokens.map(([text, isFinal, speaker, startMs]) => ({
      text,
      confidence: 0.96,
      is_final: isFinal,
      ...(speaker === undefined ? {} : { speaker }),
      ...(startMs === undefined ? {} : { start_ms: startMs, end_ms: startMs + 200 }),
    })),
    final_audio_proc_ms: 1000,
    total_audio_proc_ms: 1200,
    ...extra,
  });
}

const FINISHED = response([], { finished: true });

const LIVE_START = JSON.stringify({
  model: "stt-rt-v6",
  audio_format: "pcm_s16le",
  sample_rate: 16000,
  num_channels: 1,
  enable_speaker_diarization: true,
  enable_endpoint_detection: true,
});

const COMMAND_START = JSON.stringify({
  model: "stt-rt-v6",
  audio_format: "pcm_s16le",
  sample_rate: 16000,
  num_channels: 1,
  enable_speaker_diarization: false,
  enable_endpoint_detection: false,
});

// Answers the empty frame that ends the audio with the given responses, then closes.
function finishAfter(...messages: string[]): Behaviour {
  return ({ socket }, message) => {
    if (message !== "") return;
    for (const text of messages) socket.send(text);
    socket.send(FINISHED);
    socket.close(1000);
  };
}

// Replies to the first audio frame with the given responses.
function replyToAudio(...messages: string[]): Behaviour {
  return ({ socket, received }, message) => {
    if (typeof message === "string" || received.filter((m) => typeof m !== "string").length !== 1)
      return;
    for (const text of messages) socket.send(text);
  };
}

const span = (startMs: number, endMs: number) => ({
  startSec: startMs / 1000,
  endSec: endMs / 1000,
});

describe("Soniox start request", () => {
  test("live streams ask for speakers and endpoints, and hints become context terms", () => {
    expect(sonioxStartRequest("stt-rt-v6", ["Tim Cook", "Apple"], true)).toEqual({
      model: "stt-rt-v6",
      audio_format: "pcm_s16le",
      sample_rate: 16000,
      num_channels: 1,
      enable_speaker_diarization: true,
      enable_endpoint_detection: true,
      context: { terms: ["Tim Cook", "Apple"] },
    });
  });

  test.each([
    ["1", 1],
    ["2", 2],
    [3, 3],
    ["spk-4", 4],
    ["unknown", null],
    [undefined, null],
    [1.5, null],
  ])("speaker label %j is speaker %j", (label, speaker) => {
    expect(speakerOf(label)).toBe(speaker);
  });
});

function openLive(
  url: string,
  { hints = [], ...options }: Partial<SonioxOptions> & { hints?: string[] } = {},
) {
  const segments: LiveSegment[] = [];
  const errors: string[] = [];
  const stream = createSonioxStt({
    apiKey: "soniox_test_key",
    model: "stt-rt-v6",
    url,
    closeTimeoutMs: 100,
    ...options,
  }).openLive({
    hints,
    onSegment: (segment) => segments.push(segment),
    onError: (error) => errors.push(error.message),
  });
  return { stream, segments, errors };
}

describe("Soniox live stream", () => {
  test("connects with a Bearer key and sends the start request before any audio", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { hints: ["Tim Cook"] });
    stream.write(Uint8Array.of(1, 2));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 2);

    expect(connection.request.headers.authorization).toBe("Bearer soniox_test_key");
    expect(connection.url).toBe("/transcribe-websocket");
    expect(connection.received).toEqual([
      JSON.stringify({ ...JSON.parse(LIVE_START), context: { terms: ["Tim Cook"] } }),
      [1, 2],
    ]);
    await stream.close();
  });

  test("an interim is the whole turn so far, and <end> sends the turn final", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        response([
          ["So", false, "2", 0],
          [" what", false, "2", 200],
        ]),
        response([
          ["So", true, "2", 0],
          [" what", true, "2", 200],
          [" brings", false, "2", 400],
        ]),
        response([
          [" brings", true, "2", 400],
          [" you", true, "2", 600],
          [" here?", true, "2", 800],
          ["<end>", true],
        ]),
      ),
    );
    const { stream, segments, errors } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 3);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(segments).toEqual([
      { speaker: 2, text: "So what", final: false, turnEnd: false, span: span(0, 400) },
      { speaker: 2, text: "So what brings", final: false, turnEnd: false, span: span(0, 600) },
      {
        speaker: 2,
        text: "So what brings you here?",
        final: true,
        turnEnd: true,
        span: span(0, 1000),
      },
    ]);
    expect(errors).toEqual([]);
    await stream.close();
  });

  test("final tokens from two speakers split into one segment per speaker run", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        response([
          ["Thanks.", true, "1", 0],
          [" Sure,", true, "2", 200],
          [" anytime.", true, "2", 400],
          ["<end>", true],
        ]),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 2);

    expect(segments).toEqual([
      { speaker: 1, text: "Thanks.", final: true, turnEnd: false, span: span(0, 200) },
      { speaker: 2, text: "Sure, anytime.", final: true, turnEnd: true, span: span(200, 600) },
    ]);
    await stream.close();
  });

  test("an <end> in a later response ends the turn once, and <fin> is dropped", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        response([["Right.", true, "1", 0]]),
        response([["<end>", true]]),
        response([["<end>", true]]),
        response([["<fin>", true]]),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(segments).toEqual([
      { speaker: 1, text: "Right.", final: false, turnEnd: false, span: span(0, 200) },
      { speaker: 1, text: "Right.", final: true, turnEnd: true, span: span(0, 200) },
    ]);
    await stream.close();
  });

  test("pieces of one word join with no space between them", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        response([
          ["I", true, "1", 0],
          [" love", true, "1", 200],
          [" Sto", true, "1", 400],
          ["ck", false, "1", 600],
          ["holm", false, "1", 800],
        ]),
        response([
          ["ck", true, "1", 600],
          ["holm", true, "1", 800],
          ["<end>", true],
        ]),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 2);

    expect(segments).toEqual([
      { speaker: 1, text: "I love Stockholm", final: false, turnEnd: false, span: span(0, 1000) },
      { speaker: 1, text: "I love Stockholm", final: true, turnEnd: true, span: span(0, 1000) },
    ]);
    await stream.close();
  });

  test("close sends the empty frame and resolves when the upstream finishes, with no error", async () => {
    const upstream = await startUpstream(
      finishAfter(
        response([
          [" Bye.", true, "1", 0],
          ["<end>", true],
        ]),
      ),
    );
    const { stream, segments, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 2);
    stream.write(Uint8Array.of(2));
    await stream.close();

    expect(connection.received).toEqual([LIVE_START, [1], [2], ""]);
    expect(segments).toEqual([
      { speaker: 1, text: "Bye.", final: true, turnEnd: true, span: span(0, 200) },
    ]);
    expect(errors).toEqual([]);
  });

  test("close before open sends the start request and buffered frames, then the empty frame", async () => {
    const upstream = await startUpstream(finishAfter());
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const closed = stream.close();
    stream.write(Uint8Array.of(2));
    await closed;

    expect((await upstream.connection()).received).toEqual([LIVE_START, [1], ""]);
    expect(errors).toEqual([]);
  });

  test("an idle stream sends keepalive", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { keepAliveMs: 20 });
    const connection = await upstream.connection();
    await until(() => connection.received.length >= 2);

    expect(connection.received.slice(0, 2)).toEqual([LIVE_START, '{"type":"keepalive"}']);
    await stream.close();
  });

  test("close resolves after the close timeout when the upstream never closes, ending the open turn", async () => {
    const upstream = await startUpstream(replyToAudio(response([["Well,", true, "1", 0]])));
    const { stream, segments, errors } = openLive(upstream.url, { closeTimeoutMs: 50 });
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await until(() => segments.length === 1);
    const startedAt = Date.now();
    await stream.close();

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
    await connection.closed;
    expect(connection.received).toEqual([LIVE_START, [1], ""]);
    expect(segments.at(-1)).toEqual({
      speaker: 1,
      text: "Well,",
      final: true,
      turnEnd: true,
      span: span(0, 200),
    });
    expect(errors).toEqual([]);
  });

  test("an error response calls onError once and drops later frames", async () => {
    const upstream = await startUpstream(({ socket }, message) => {
      if (typeof message === "string") return;
      socket.send(
        JSON.stringify({
          tokens: [],
          error_code: 503,
          error_type: "service_unavailable",
          error_message: "Cannot continue request (code 11).",
        }),
      );
      socket.close(1011);
    });
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await connection.closed;
    stream.write(Uint8Array.of(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Soniox: Cannot continue request (code 11)."]);
    expect(connection.received).toEqual([LIVE_START, [1]]);
  });

  test("an unexpected upstream close calls onError once", async () => {
    const upstream = await startUpstream(({ socket }) => socket.close(1011));
    const { stream, errors } = openLive(upstream.url);
    await (await upstream.connection()).closed;
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Soniox: connection closed (1011)"]);
    await stream.close();
  });

  test("a refused connection calls onError once", async () => {
    const upstream = await startUpstream(undefined, { rejectWith: 401 });
    const { errors } = openLive(upstream.url);
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Soniox: Unexpected server response: 401"]);
  });
});

function open(
  url: string,
  { hints = [], ...options }: Partial<SonioxOptions> & { hints?: string[] } = {},
) {
  const interims: string[] = [];
  const stream = createSonioxStt({
    apiKey: "soniox_test_key",
    model: "stt-rt-v6",
    url,
    ...options,
  }).open({
    hints,
    onInterim: (text) => interims.push(text),
  });
  return { stream, interims };
}

describe("Soniox command stream", () => {
  test("interims show the finals so far plus the pending tokens, and finish returns the finals", async () => {
    const finishWith = finishAfter(response([[" g2", true]]));
    const upstream = await startUpstream((upstream, message) => {
      finishWith(upstream, message);
      if (upstream.received.length !== 2) return;
      upstream.socket.send(response([["tim", false]]));
      upstream.socket.send(response([["tim", false]]));
      upstream.socket.send(
        response([
          ["tim", true],
          [" cook", false],
        ]),
      );
      upstream.socket.send(
        response([
          [" cook", true],
          [" about", true],
        ]),
      );
    });
    const { stream, interims } = open(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => interims.length === 3);

    expect(interims).toEqual(["tim", "tim cook", "tim cook about"]);
    expect(await stream.finish()).toBe("tim cook about g2");
    expect((await upstream.connection()).received).toEqual([
      COMMAND_START,
      Array.from(new Uint8Array(3200)),
      "",
    ]);
  });

  test("finish before open flushes the buffered frames, then sends the empty frame", async () => {
    const upstream = await startUpstream(finishAfter(response([["hello", true]])));
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1));
    const finished = stream.finish();
    stream.write(Uint8Array.of(2));

    expect(await finished).toBe("hello");
    expect((await upstream.connection()).received).toEqual([COMMAND_START, [1], ""]);
  });

  test("an error response rejects finish", async () => {
    const upstream = await startUpstream(({ socket }, message) => {
      if (typeof message === "string") return;
      socket.send(
        JSON.stringify({
          tokens: [],
          error_code: 401,
          error_message: "Incorrect API key provided.",
        }),
      );
    });
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1));
    await (await upstream.connection()).closed;

    await expect(stream.finish()).rejects.toThrow(new Error("Soniox: Incorrect API key provided."));
  });

  test("finish resolves with the finals so far when the upstream never closes", async () => {
    const upstream = await startUpstream(({ socket }, message) => {
      if (typeof message !== "string") socket.send(response([["partial words", true]]));
    });
    const { stream, interims } = open(upstream.url, { closeTimeoutMs: 50 });
    stream.write(Uint8Array.of(1));
    await until(() => interims.length === 1);

    expect(await stream.finish()).toBe("partial words");
  });

  test("abort closes the socket without the empty frame", async () => {
    const upstream = await startUpstream();
    const { stream } = open(upstream.url);
    const connection = await upstream.connection();
    await until(() => connection.received.length === 1);
    stream.abort();

    await connection.closed;
    expect(connection.received).toEqual([COMMAND_START]);
  });
});
