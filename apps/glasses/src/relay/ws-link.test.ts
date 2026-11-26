import {
  type ClientMessage,
  encodeMessage,
  fixtureRadar,
  type ServerMessage,
} from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createWsLink,
  type SocketEvents,
  socketUrl,
  type WebSocketLike,
  type WsLinkStatus,
} from "./ws-link";

const RADAR = fixtureRadar(new Date("2026-11-25T10:00:00.000Z"));
const SNAPSHOT: ServerMessage = { type: "snapshot", radar: RADAR };
const HELLO = '{"type":"hello","protocol":1,"deviceToken":"tok_1"}';
const OFFLINE: ServerMessage = { type: "error", code: "upstream_failed", message: "Offline" };
const EXECUTE: ClientMessage = { type: "execute", planId: "plan-1", itemIds: ["save"] };
const PCM = new Uint8Array([1, 0, 255, 127]);

class FakeSocket implements WebSocketLike {
  readonly sent: Array<string | Uint8Array> = [];
  closed = false;

  constructor(
    readonly url: string,
    private readonly events: SocketEvents,
  ) {}

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.events.open();
  }

  receive(message: ServerMessage | string): void {
    this.events.message(typeof message === "string" ? message : encodeMessage(message));
  }

  drop(): void {
    this.events.close();
  }
}

function harness() {
  const sockets: FakeSocket[] = [];
  const statuses: WsLinkStatus[] = [];
  const received: ServerMessage[] = [];
  const delays: number[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const link = createWsLink({
    relayUrl: "http://127.0.0.1:8850",
    deviceToken: "tok_1",
    onStatus: (status) => statuses.push(status),
    createSocket: (url, events) => {
      const socket = new FakeSocket(url, events);
      sockets.push(socket);
      return socket;
    },
    setTimer: (run, ms) => {
      delays.push(ms);
      timers.set(nextTimer, run);
      return nextTimer++;
    },
    clearTimer: (timer) => {
      timers.delete(timer);
    },
  });
  link.onMessage((message) => received.push(message));

  const latest = (): FakeSocket => {
    const socket = sockets.at(-1);
    if (socket === undefined) throw new Error("no socket yet");
    return socket;
  };

  return {
    link,
    sockets,
    statuses,
    received,
    delays,
    latest,
    pendingTimers: () => timers.size,
    // Runs the one pending retry timer, as if its delay had passed.
    elapse: () => {
      const [entry, ...rest] = [...timers];
      if (entry === undefined || rest.length > 0) {
        throw new Error(`expected one timer, found ${timers.size}`);
      }
      timers.delete(entry[0]);
      entry[1]();
    },
    goOnline: () => {
      latest().open();
      latest().receive(SNAPSHOT);
    },
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("socket url", () => {
  test.each([
    ["http://127.0.0.1:8850", "ws://127.0.0.1:8850/ws"],
    ["https://relay.example.com", "wss://relay.example.com/ws"],
    ["https://relay.example.com/", "wss://relay.example.com/ws"],
  ])("%s becomes %s", (relayUrl, url) => {
    expect(socketUrl(relayUrl)).toBe(url);
  });

  test("the link opens its first socket there right away", () => {
    const { sockets, statuses } = harness();
    expect(sockets.map((socket) => socket.url)).toEqual(["ws://127.0.0.1:8850/ws"]);
    expect(statuses).toEqual(["connecting"]);
  });
});

describe("connecting", () => {
  test("sends hello with the protocol version and token on open", () => {
    const { latest } = harness();
    expect(latest().sent).toEqual([]);
    latest().open();
    expect(latest().sent).toEqual([HELLO]);
  });

  test("reports online when the first snapshot arrives, not on open", () => {
    const { latest, statuses, received } = harness();
    latest().open();
    expect(statuses).toEqual(["connecting"]);
    latest().receive(SNAPSHOT);
    expect(statuses).toEqual(["connecting", "online"]);
    expect(received).toEqual([SNAPSHOT]);
    latest().receive(SNAPSHOT);
    expect(statuses).toEqual(["connecting", "online"]);
    expect(received).toEqual([SNAPSHOT, SNAPSHOT]);
  });

  test("an unparseable frame is logged and dropped", () => {
    const { latest, statuses, received } = harness();
    latest().open();
    latest().receive("not json");
    latest().receive('{"type":"teleport"}');
    expect(received).toEqual([]);
    expect(statuses).toEqual(["connecting"]);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});

describe("reconnecting", () => {
  test("retries after 1 s, 2 s, 4 s, then every 8 s", () => {
    const { goOnline, latest, elapse, delays, statuses, sockets } = harness();
    goOnline();
    latest().drop();
    for (let failure = 0; failure < 4; failure++) {
      elapse();
      latest().drop();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 8000]);
    expect(sockets).toHaveLength(5);
    expect(statuses).toEqual([
      "connecting",
      "online",
      "offline",
      "connecting",
      "offline",
      "connecting",
      "offline",
      "connecting",
      "offline",
      "connecting",
      "offline",
    ]);
  });

  test("a snapshot resets the backoff", () => {
    const { goOnline, latest, elapse, delays } = harness();
    latest().drop();
    elapse();
    latest().open();
    latest().drop();
    elapse();
    goOnline();
    latest().drop();
    expect(delays).toEqual([1000, 2000, 1000]);
  });

  test("an open socket that closes before its snapshot counts as a failure", () => {
    const { goOnline, latest, elapse, delays } = harness();
    goOnline();
    latest().drop();
    elapse();
    latest().open();
    latest().drop();
    expect(delays).toEqual([1000, 2000]);
  });

  test("reconnectNow skips the wait and keeps the backoff count", () => {
    const { goOnline, latest, link, sockets, pendingTimers, delays, statuses } = harness();
    goOnline();
    latest().drop();
    expect(pendingTimers()).toBe(1);
    link.reconnectNow();
    expect(pendingTimers()).toBe(0);
    expect(sockets).toHaveLength(2);
    expect(statuses.at(-1)).toBe("connecting");
    latest().drop();
    expect(delays).toEqual([1000, 2000]);
  });

  test("reconnectNow does nothing while connecting or online", () => {
    const { goOnline, link, sockets, statuses } = harness();
    link.reconnectNow();
    expect(sockets).toHaveLength(1);
    goOnline();
    link.reconnectNow();
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "online"]);
  });

  test("events from a socket the link replaced are ignored", () => {
    const { goOnline, latest, link, sockets, statuses, received } = harness();
    goOnline();
    const old = latest();
    old.drop();
    link.reconnectNow();
    old.receive(SNAPSHOT);
    old.drop();
    expect(sockets).toHaveLength(2);
    expect(statuses).toEqual(["connecting", "online", "offline", "connecting"]);
    expect(received).toEqual([SNAPSHOT]);
  });
});

describe("unauthorized", () => {
  test("reports unpaired, closes the socket, and never retries", () => {
    const { latest, link, sockets, statuses, received, pendingTimers } = harness();
    latest().open();
    latest().receive({ type: "error", code: "unauthorized", message: "Unknown device token" });
    expect(statuses).toEqual(["connecting", "unpaired"]);
    expect(latest().closed).toBe(true);
    expect(received).toEqual([]);
    latest().drop();
    link.reconnectNow();
    expect(pendingTimers()).toBe(0);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "unpaired"]);
  });
});

describe("send", () => {
  test("while online it goes out on the socket", () => {
    const { goOnline, latest, link } = harness();
    goOnline();
    link.send({ type: "utterance", text: "Elena" });
    expect(latest().sent).toEqual([HELLO, '{"type":"utterance","text":"Elena"}']);
  });

  test("while not online it never reaches a socket, even after reconnecting", () => {
    const { goOnline, latest, link, elapse, sockets, received } = harness();
    link.send(EXECUTE);
    latest().open();
    link.send(EXECUTE);
    latest().receive(SNAPSHOT);
    latest().drop();
    link.send(EXECUTE);
    elapse();
    goOnline();
    expect(sockets.map((socket) => socket.sent)).toEqual([[HELLO], [HELLO]]);
    expect(received).toEqual([OFFLINE, OFFLINE, SNAPSHOT, OFFLINE, SNAPSHOT]);
  });
});

describe("sendAudio", () => {
  test("while online it sends the frame's bytes as one binary frame, unchanged", () => {
    const { goOnline, latest, link } = harness();
    goOnline();
    link.sendAudio(PCM);
    link.sendAudio(PCM);
    expect(latest().sent).toEqual([HELLO, new Uint8Array([1, 0, 255, 127]), PCM]);
    expect(latest().sent[1]).toBe(PCM);
  });

  test("while not online it is dropped silently and never queued, even after reconnecting", () => {
    const { goOnline, latest, link, elapse, sockets, received } = harness();
    link.sendAudio(PCM);
    latest().open();
    link.sendAudio(PCM);
    latest().receive(SNAPSHOT);
    latest().drop();
    link.sendAudio(PCM);
    elapse();
    goOnline();
    link.close();
    link.sendAudio(PCM);
    expect(sockets.map((socket) => socket.sent)).toEqual([[HELLO], [HELLO]]);
    expect(received).toEqual([SNAPSHOT, SNAPSHOT]);
  });
});

describe("close", () => {
  test("while online it closes the socket and reports nothing more", () => {
    const { goOnline, latest, link, statuses, pendingTimers } = harness();
    goOnline();
    link.close();
    expect(latest().closed).toBe(true);
    latest().drop();
    expect(pendingTimers()).toBe(0);
    expect(statuses).toEqual(["connecting", "online"]);
  });

  test("while waiting it cancels the retry", () => {
    const { goOnline, latest, link, sockets, statuses, pendingTimers } = harness();
    goOnline();
    latest().drop();
    link.close();
    link.reconnectNow();
    expect(pendingTimers()).toBe(0);
    expect(sockets).toHaveLength(1);
    expect(statuses).toEqual(["connecting", "online", "offline"]);
  });

  test("a send after close is dropped with the Offline error", () => {
    const { goOnline, latest, link, received } = harness();
    goOnline();
    link.close();
    link.send(EXECUTE);
    expect(latest().sent).toEqual([HELLO]);
    expect(received).toEqual([SNAPSHOT, OFFLINE]);
  });
});
