import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { createDeepgramStt, type DeepgramOptions, listenUrl } from "./stt-deepgram";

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
    const upstream = await startUpstream(closeAfter("intro elena", "to alex "));
    const { stream } = open(upstream.url);
    stream.write(Uint8Array.of(1, 2));
    stream.write(Uint8Array.of(3, 4));
    stream.write(Uint8Array.of(5));
    const connection = await upstream.connection();
    await until(() => connection.received.length === 3);
    stream.write(Uint8Array.of(6));

    expect(await stream.finish()).toBe("intro elena to alex");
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
      upstream.socket.send(results("intro", false));
      upstream.socket.send(results("intro elena", false));
      upstream.socket.send(results("intro elena", false));
      upstream.socket.send(results("intro elena to", true));
      upstream.socket.send(results("alex", false));
    });
    const { stream, interims } = open(upstream.url);
    stream.write(new Uint8Array(3200));
    await until(() => interims.length === 3);

    expect(interims).toEqual(["intro", "intro elena", "intro elena to alex"]);
    expect(await stream.finish()).toBe("intro elena to about g2");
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
