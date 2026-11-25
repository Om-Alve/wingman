import {
  type ClientMessage,
  encodeMessage,
  parseClientMessage,
  type ServerMessage,
} from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import { seedDemo } from "../dev/seed";
import { createServices, type Services } from "../services";
import { ALEX, ELENA, fakeDeps } from "../testing";
import { Hub, sessionDeps } from "./hub";

const DEMO_TOKEN = "tok_demo";
const OTHER_TOKEN = "tok_other";

let services: Services;
let hub: Hub;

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
  );
  pairDevice("demo");
  pairDevice("u_other");
  seedDemo(services, "demo");
  hub = new Hub(sessionDeps(services));
});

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
        },
      },
    ]);
    expect(client.closes()).toBe(0);
    expect(client.session.readyUid).toBe("demo");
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
  const NOT_YET: ServerMessage = {
    type: "error",
    code: "bad_message",
    message: "Not available yet",
  };

  test.each<[string, ClientMessage, ServerMessage[]]>([
    [
      "lookup hit",
      { type: "lookup", query: "Elena from TonX" },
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
      [{ type: "error", code: "not_found", message: 'No match for "who is that"' }],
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
    ["audio_start", { type: "audio_start" }, [NOT_YET]],
    ["audio_stop", { type: "audio_stop" }, [NOT_YET]],
    ["execute", { type: "execute", planId: "p_1", itemIds: ["a"] }, [NOT_YET]],
    ["discard", { type: "discard", planId: "p_1" }, [NOT_YET]],
    ["hello again", { type: "hello", protocol: 1, deviceToken: DEMO_TOKEN }, []],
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
