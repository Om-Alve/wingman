import { describe, expect, test } from "vitest";
import { createFakeTelegram } from "./telegram";

describe("fake Telegram", () => {
  test("the outbox keeps sends in order with message ids counting up from 1", async () => {
    const telegram = createFakeTelegram({ reachable: ["alexchen"] });
    expect(
      await telegram.sendOptIn({ introId: "i_1", toHandle: "alexchen", text: "Want an intro?" }),
    ).toEqual({ messageId: 1 });
    expect(await telegram.sendMessage({ toHandle: "elena_tonx", text: "Meet Alex" })).toEqual({
      messageId: 2,
    });
    expect(telegram.outbox).toEqual([
      {
        kind: "opt_in",
        toHandle: "alexchen",
        text: "Want an intro?",
        introId: "i_1",
        messageId: 1,
      },
      { kind: "message", toHandle: "elena_tonx", text: "Meet Alex", messageId: 2 },
    ]);
  });

  test("canReach answers from the reachable handles, ignoring @ and case", async () => {
    const telegram = createFakeTelegram({ reachable: ["alexchen"] });
    expect(await telegram.canReach("alexchen")).toBe(true);
    expect(await telegram.canReach("@AlexChen")).toBe(true);
    expect(await telegram.canReach("elena_tonx")).toBe(false);
  });

  test("canReachWearer reaches every wearer by default, else only the listed ones", async () => {
    expect(await createFakeTelegram({ reachable: [] }).canReachWearer("demo")).toBe(true);
    const listed = createFakeTelegram({ reachable: [], wearers: ["demo"] });
    expect(await listed.canReachWearer("demo")).toBe(true);
    expect(await listed.canReachWearer("u_other")).toBe(false);
  });

  test("sendToWearer records a message for a reachable wearer and refuses the rest", async () => {
    const telegram = createFakeTelegram({ reachable: [], wearers: ["demo"] });
    expect(await telegram.sendToWearer("demo", "Debrief: Tim")).toBe(true);
    expect(await telegram.sendToWearer("u_other", "Debrief: Tim")).toBe(false);
    expect(telegram.outbox).toEqual([
      { kind: "wearer", uid: "demo", text: "Debrief: Tim", messageId: 1 },
    ]);
  });

  test("inviteLink is a deep link to the demo bot", () => {
    expect(createFakeTelegram({ reachable: [] }).inviteLink("i_7")).toBe(
      "https://t.me/backchannel_demo_bot?start=intro_i_7",
    );
  });

  test("answer invokes the registered handler and returns its reply", async () => {
    const telegram = createFakeTelegram({ reachable: [] });
    const answers: unknown[] = [];
    telegram.onOptInAnswer(async (answer) => {
      answers.push(answer);
      return { reply: "Connected." };
    });
    expect(await telegram.answer("i_1", true)).toEqual({ reply: "Connected." });
    expect(answers).toEqual([{ introId: "i_1", accepted: true }]);
  });

  test("openInvite makes the opener reachable, then invokes the invite handler", async () => {
    const telegram = createFakeTelegram({ reachable: [] });
    const reachableDuringHandler: boolean[] = [];
    const events: unknown[] = [];
    telegram.onInviteOpened(async (event) => {
      events.push(event);
      reachableDuringHandler.push(await telegram.canReach("alexchen"));
      return { reply: null };
    });
    expect(await telegram.openInvite("i_1", "@AlexChen")).toEqual({ reply: null });
    expect(events).toEqual([{ introId: "i_1", handle: "@AlexChen" }]);
    expect(reachableDuringHandler).toEqual([true]);
    expect(telegram.outbox).toEqual([]);
  });

  test("openInvite with no handler registered throws a clear error", async () => {
    await expect(createFakeTelegram({ reachable: [] }).openInvite("i_1", "x")).rejects.toThrow(
      "No invite handler is registered",
    );
  });

  test("answer with no handler registered throws a clear error", async () => {
    await expect(createFakeTelegram({ reachable: [] }).answer("i_1", true)).rejects.toThrow(
      "No opt-in answer handler is registered",
    );
  });
});
