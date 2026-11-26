import { describe, expect, test } from "vitest";
import { createFakeTelegram } from "./telegram";

describe("fake Telegram", () => {
  test("the outbox keeps sends in order with message ids counting up from 1", async () => {
    const telegram = createFakeTelegram({ reachable: ["elena_tonx"], wearers: ["demo"] });
    expect(await telegram.sendMessage({ toHandle: "elena_tonx", text: "Great chat" })).toEqual({
      messageId: 1,
    });
    expect(await telegram.sendToWearer("demo", "Recap: Elena")).toBe(true);
    expect(await telegram.sendMessage({ toHandle: "alexchen", text: "Deck" })).toEqual({
      messageId: 3,
    });
    expect(telegram.outbox).toEqual([
      { kind: "message", toHandle: "elena_tonx", text: "Great chat", messageId: 1 },
      { kind: "wearer", uid: "demo", text: "Recap: Elena", messageId: 2 },
      { kind: "message", toHandle: "alexchen", text: "Deck", messageId: 3 },
    ]);
  });

  test("canReach answers from the reachable handles, ignoring @ and case", async () => {
    const telegram = createFakeTelegram({ reachable: ["alexchen"] });
    expect(await telegram.canReach("alexchen")).toBe(true);
    expect(await telegram.canReach("@AlexChen")).toBe(true);
    expect(await telegram.canReach("elena_tonx")).toBe(false);
  });

  test("canReachWearer reaches no wearer by default, only the listed ones", async () => {
    expect(await createFakeTelegram({ reachable: [] }).canReachWearer("demo")).toBe(false);
    const listed = createFakeTelegram({ reachable: [], wearers: ["demo"] });
    expect(await listed.canReachWearer("demo")).toBe(true);
    expect(await listed.canReachWearer("u_other")).toBe(false);
  });

  test("reachWearer makes one wearer reachable from then on", async () => {
    const telegram = createFakeTelegram({ reachable: [] });
    expect(await telegram.sendToWearer("demo", "Recap")).toBe(false);
    telegram.reachWearer("demo");
    expect(await telegram.canReachWearer("demo")).toBe(true);
    expect(await telegram.canReachWearer("u_other")).toBe(false);
    expect(await telegram.sendToWearer("demo", "Recap")).toBe(true);
  });

  test("sendToWearer records a message for a reachable wearer and refuses the rest", async () => {
    const telegram = createFakeTelegram({ reachable: [], wearers: ["demo"] });
    expect(await telegram.sendToWearer("demo", "Debrief: Tim")).toBe(true);
    expect(await telegram.sendToWearer("u_other", "Debrief: Tim")).toBe(false);
    expect(telegram.outbox).toEqual([
      { kind: "wearer", uid: "demo", text: "Debrief: Tim", messageId: 1 },
    ]);
  });
});
