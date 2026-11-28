import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import type { LiveSegment } from "./stt";
import { createDeepgramStt, type DeepgramOptions, listenUrl, liveListenUrl } from "./stt-deepgram";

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
    url: `ws://127.0.0.1:${address.port}/v1/listen`,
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

function results(transcript: string, isFinal: boolean): string {
  return JSON.stringify({
    type: "Results",
    channel_index: [0, 1],
    duration: 1,
    start: 0,
    is_final: isFinal,
    speech_final: isFinal,
    channel: { alternatives: [{ transcript, confidence: 0.98, words: [] }] },
    metadata: {
      request_id: "req_1",
      model_info: { name: "general-nova-3", version: "2025", arch: "nova-3" },
      model_uuid: "model_1",
    },
  });
}

const METADATA = JSON.stringify({
  type: "Metadata",
  transaction_key: "deprecated",
  request_id: "req_1",
  sha256: "abc",
  created: "2026-11-25T10:00:00.000Z",
  duration: 1.2,
  channels: 1,
});

const CLOSE_STREAM = '{"type":"CloseStream"}';

function closeAfter(...finals: string[]): Behaviour {
  return ({ socket }, message) => {
    if (message !== CLOSE_STREAM) return;
    for (const text of finals) socket.send(results(text, true));
    socket.send(METADATA);
    socket.close(1000);
  };
}

function open(
  url: string,
  { hints = [], ...options }: Partial<DeepgramOptions> & { hints?: string[] } = {},
) {
  const interims: string[] = [];
  const stream = createDeepgramStt({
    apiKey: "dg_test_key",
    model: "nova-3",
    url,
    ...options,
  }).open({ hints, onInterim: (text) => interims.push(text) });
  return { stream, interims };
}

describe("Deepgram listen URL", () => {
  test.each([
    [
      "nova-3 passes each hint as a keyterm and redacts usage",
      "nova-3",
      ["Elena Volkova", "TonX"],
      "wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&keyterm=Elena+Volkova&keyterm=TonX&redact_usage=true",
    ],
    [
      "nova-2 passes unique hint words as keywords",
      "nova-2-general",
      ["Elena Volkova", "Volkova Labs"],
      "wss://api.deepgram.com/v1/listen?model=nova-2-general&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&keywords=Elena&keywords=Volkova&keywords=Labs&redact_usage=true",
    ],
    [
      "a model with no hint support skips hints",
      "custom",
      ["Elena Volkova"],
      "wss://api.deepgram.com/v1/listen?model=custom&encoding=linear16&sample_rate=16000&channels=1&interim_results=true",
    ],
    [
      "no hints adds no hint or redaction parameters",
      "nova-3",
      [],
      "wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true",
    ],
  ])("%s", (_label, model, hints, expected) => {
    expect(listenUrl("wss://api.deepgram.com/v1/listen", model, hints)).toBe(expected);
  });
});

describe("Deepgram stt stream", () => {
  test("connects with the Authorization header and the streaming query parameters", async () => {
    const upstream = await startUpstream();
    const { stream } = open(upstream.url, { hints: ["Elena Volkova", "TonX"] });
    const connection = await upstream.connection();

    expect(connection.request.headers.authorization).toBe("Token dg_test_key");
    expect(connection.url).toBe(
      "/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&keyterm=Elena+Volkova&keyterm=TonX&redact_usage=true",
    );
    stream.abort();
  });

  test("frames written before open arrive in order, then finish sends CloseStream and resolves the finals", async () => {
    const upstream = await startUpstream(closeAfter("tim cook", "from apple "));
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1, 2));
    stream.write(Uint8Array.of(3, 4));
    stream.write(Uint8Array.of(5));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 3);
    stream.write(Uint8Array.of(6));

    expect(await stream.finish()).toBe("tim cook from apple");
    expect(connection.received).toEqual([[1, 2], [3, 4], [5], [6], CLOSE_STREAM]);
  });

  test("finish before open flushes the buffered frames, then sends CloseStream", async () => {
    const upstream = await startUpstream(closeAfter("hello"));
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1));
    stream.write(Uint8Array.of(2));
    const finished = stream.finish();
    stream.write(Uint8Array.of(3));

    expect(await finished).toBe("hello");
    expect((await upstream.connection()).received).toEqual([[1], [2], CLOSE_STREAM]);
  });

  test("interim results report the finals so far plus the current interim", async () => {
    const finishWith = closeAfter("about g2");
    const upstream = await startUpstream((upstream, message) => {
      finishWith(upstream, message);
      if (upstream.received.length > 1) return;
      upstream.socket.send(results("tim", false));
      upstream.socket.send(results("tim cook", false));
      upstream.socket.send(results("tim cook", false));
      upstream.socket.send(results("tim cook from", true));
      upstream.socket.send(results("apple", false));
    });
    const { stream, interims } = open(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => interims.length === 3);

    expect(interims).toEqual(["tim", "tim cook", "tim cook from apple"]);
    expect(await stream.finish()).toBe("tim cook from about g2");
  });

  test("an upstream close before finish resolves with the finals so far", async () => {
    const upstream = await startUpstream(({ socket }) => {
      socket.send(results("hello there", true));
      socket.send(results("and", false));
      socket.close(1011);
    });
    const { stream } = open(upstream.url);
    stream.write(new Uint8Array(3200));
    await (await upstream.connection()).closed;

    expect(await stream.finish()).toBe("hello there");
  });

  test("an upstream Error message rejects finish and later writes are dropped", async () => {
    const upstream = await startUpstream(({ socket }) => {
      socket.send(
        JSON.stringify({
          type: "Error",
          variant: "SchemaError",
          description: "Could not parse the client message",
        }),
      );
    });
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await connection.closed;
    stream.write(Uint8Array.of(2));

    await expect(stream.finish()).rejects.toThrow(
      new Error("Deepgram: Could not parse the client message"),
    );
    expect(connection.received).toEqual([[1]]);
  });

  test("a refused connection rejects finish with a Deepgram error", async () => {
    const upstream = await startUpstream(undefined, { rejectWith: 401 });
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1));

    await expect(stream.finish()).rejects.toThrow(
      new Error("Deepgram: Unexpected server response: 401"),
    );
    stream.write(Uint8Array.of(2));
  });

  test("finish resolves with the finals so far when the upstream never closes", async () => {
    const upstream = await startUpstream(({ socket, received }) => {
      if (received.length === 1) socket.send(results("partial words", true));
    });
    const { stream } = open(upstream.url, { finishTimeoutMs: 50 });
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 1);
    const startedAt = Date.now();

    expect(await stream.finish()).toBe("partial words");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
    await connection.closed;
    expect(connection.received).toEqual([[1], CLOSE_STREAM]);
  });

  test("abort closes the socket without CloseStream", async () => {
    const upstream = await startUpstream();
    const { stream } = open(upstream.url);
    const connection = await upstream.connection();
    await until(() => connection.socket.readyState === connection.socket.OPEN);
    stream.abort();

    await connection.closed;
    expect(connection.received).toEqual([]);
  });

  test("an open stream with no audio sends KeepAlive", async () => {
    const upstream = await startUpstream();
    const { stream } = open(upstream.url, { keepAliveMs: 20 });
    const connection = await upstream.connection();
    await until(() => connection.received.length > 0);

    expect(connection.received[0]).toBe('{"type":"KeepAlive"}');
    stream.abort();
  });
});

type LiveWord = [word: string, punctuated: string, speaker: number];

function liveResults(
  words: readonly LiveWord[],
  { final, speechFinal = false }: { final: boolean; speechFinal?: boolean },
): string {
  return JSON.stringify({
    type: "Results",
    channel_index: [0, 1],
    duration: 1,
    start: 0,
    is_final: final,
    speech_final: speechFinal,
    channel: {
      alternatives: [
        {
          transcript: words.map(([, punctuated]) => punctuated).join(" "),
          confidence: 0.97,
          words: words.map(([word, punctuated, speaker], index) => ({
            word,
            start: index * 0.4,
            end: index * 0.4 + 0.3,
            confidence: 0.97,
            punctuated_word: punctuated,
            speaker,
          })),
        },
      ],
    },
    metadata: {
      request_id: "req_1",
      model_info: { name: "general-nova-3", version: "2025", arch: "nova-3" },
      model_uuid: "model_1",
    },
  });
}

// The span liveResults gives the words from index first to index last.
const spoken = (first: number, last: number) => ({
  startSec: first * 0.4,
  endSec: last * 0.4 + 0.3,
});

const utteranceEnd = (lastWordEnd: number) =>
  JSON.stringify({ type: "UtteranceEnd", channel: [0, 1], last_word_end: lastWordEnd });

function openLive(
  url: string,
  { hints = [], ...options }: Partial<DeepgramOptions> & { hints?: string[] } = {},
) {
  const segments: LiveSegment[] = [];
  const errors: string[] = [];
  const stream = createDeepgramStt({
    apiKey: "dg_test_key",
    model: "nova-3",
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

// Replies to the first audio frame with the given upstream messages.
function replyToAudio(...messages: string[]): Behaviour {
  return ({ socket, received }, message) => {
    if (typeof message === "string" || received.length !== 1) return;
    for (const text of messages) socket.send(text);
  };
}

const LIVE_QUERY =
  "model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&diarize=true&endpointing=300&utterance_end_ms=1000&smart_format=true&filler_words=false";

describe("Deepgram live stream", () => {
  test("the live URL adds diarization, endpointing, utterance end, and smart formatting", () => {
    expect(liveListenUrl("wss://api.deepgram.com/v1/listen", "nova-3", ["Tim Cook", "Apple"])).toBe(
      `wss://api.deepgram.com/v1/listen?${LIVE_QUERY}&keyterm=Tim+Cook&keyterm=Apple&redact_usage=true`,
    );
  });

  test("connects with the Authorization header and the literal live query", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { hints: ["Tim Cook", "Apple"] });
    const connection = await upstream.connection();

    expect(connection.request.headers.authorization).toBe("Token dg_test_key");
    expect(connection.url).toBe(
      `/v1/listen?${LIVE_QUERY}&keyterm=Tim+Cook&keyterm=Apple&redact_usage=true`,
    );
    await stream.close();
  });

  test("interim, final, and speech_final results become segments with punctuated words", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        liveResults([["so", "So", 1]], { final: false }),
        liveResults(
          [
            ["so", "So", 1],
            ["what", "what", 1],
          ],
          { final: false },
        ),
        liveResults(
          [
            ["so", "So", 1],
            ["what", "what", 1],
            ["brings", "brings", 1],
          ],
          { final: true },
        ),
        liveResults(
          [
            ["you", "you", 1],
            ["here", "here?", 1],
          ],
          { final: true, speechFinal: true },
        ),
      ),
    );
    const { stream, segments, errors } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 4);

    expect(segments).toEqual([
      { speaker: 1, text: "So", final: false, turnEnd: false, span: spoken(0, 0) },
      { speaker: 1, text: "So what", final: false, turnEnd: false, span: spoken(0, 1) },
      { speaker: 1, text: "So what brings", final: true, turnEnd: false, span: spoken(0, 2) },
      { speaker: 1, text: "you here?", final: true, turnEnd: true, span: spoken(0, 1) },
    ]);
    expect(errors).toEqual([]);
    await stream.close();
  });

  test("a final result with two speakers splits into one segment per speaker run", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        liveResults(
          [
            ["thanks", "Thanks.", 0],
            ["sure", "Sure,", 1],
            ["anytime", "anytime.", 1],
          ],
          { final: true, speechFinal: true },
        ),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 2);

    expect(segments).toEqual([
      { speaker: 0, text: "Thanks.", final: true, turnEnd: false, span: spoken(0, 0) },
      { speaker: 1, text: "Sure, anytime.", final: true, turnEnd: true, span: spoken(1, 2) },
    ]);
    await stream.close();
  });

  test("a result without words is one segment with no speaker", async () => {
    const upstream = await startUpstream(replyToAudio(results("hello there", true)));
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 1);

    expect(segments).toEqual([{ speaker: null, text: "hello there", final: true, turnEnd: true }]);
    await stream.close();
  });

  test("UtteranceEnd ends a turn that speech_final left open, once, and -1 is ignored", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        liveResults([["right", "Right.", 1]], { final: true }),
        utteranceEnd(-1),
        utteranceEnd(1.3),
        utteranceEnd(2.6),
        liveResults([["okay", "Okay.", 0]], { final: true, speechFinal: true }),
        utteranceEnd(3.1),
        liveResults([], { final: true, speechFinal: false }),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 3);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(segments).toEqual([
      { speaker: 1, text: "Right.", final: true, turnEnd: false, span: spoken(0, 0) },
      { speaker: 1, text: "", final: true, turnEnd: true },
      { speaker: 0, text: "Okay.", final: true, turnEnd: true, span: spoken(0, 0) },
    ]);
    await stream.close();
  });

  test("an empty speech_final result ends the open turn", async () => {
    const upstream = await startUpstream(
      replyToAudio(
        liveResults([["right", "Right.", 1]], { final: true }),
        liveResults([], { final: true, speechFinal: true }),
      ),
    );
    const { stream, segments } = openLive(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => segments.length === 2);

    expect(segments).toEqual([
      { speaker: 1, text: "Right.", final: true, turnEnd: false, span: spoken(0, 0) },
      { speaker: 1, text: "", final: true, turnEnd: true },
    ]);
    await stream.close();
  });

  test("frames written before open arrive first, and an idle stream sends KeepAlive", async () => {
    const upstream = await startUpstream();
    const { stream } = openLive(upstream.url, { keepAliveMs: 20 });
    stream.write(Uint8Array.of(1));
    stream.write(Uint8Array.of(2));
    const connection = await upstream.connection();
    await until(() => connection.received.length >= 3);

    expect(connection.received.slice(0, 3)).toEqual([[1], [2], '{"type":"KeepAlive"}']);
    await stream.close();
  });

  test("close sends CloseStream and resolves when the upstream closes, with no error", async () => {
    const upstream = await startUpstream(closeAfter());
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 1);
    stream.write(Uint8Array.of(2));
    await stream.close();

    expect(connection.received).toEqual([[1], [2], CLOSE_STREAM]);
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

  test("an upstream Error message calls onError once and drops later frames", async () => {
    const upstream = await startUpstream(({ socket }) => {
      socket.send(JSON.stringify({ type: "Error", variant: "Overloaded", description: "Busy" }));
    });
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    const connection = await upstream.connection();
    await connection.closed;
    stream.write(Uint8Array.of(2));

    expect(errors).toEqual(["Deepgram: Busy"]);
    expect(connection.received).toEqual([[1]]);
  });

  test("an unexpected upstream close calls onError once", async () => {
    const upstream = await startUpstream(({ socket }) => socket.close(1011));
    const { stream, errors } = openLive(upstream.url);
    stream.write(Uint8Array.of(1));
    await (await upstream.connection()).closed;
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Deepgram: connection closed (1011)"]);
    await stream.close();
  });

  test("a refused connection calls onError once", async () => {
    const upstream = await startUpstream(undefined, { rejectWith: 401 });
    const { errors } = openLive(upstream.url);
    await until(() => errors.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors).toEqual(["Deepgram: Unexpected server response: 401"]);
  });
});
