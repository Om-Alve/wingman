import type { ActionPlan, Debrief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import type { Conversation, Turn } from "../live/conversation";
import type { ProfilePort, WearerProfile } from "../ports/research";
import { createPlanStore, type PlanStore } from "../stores/plans";
import { fakeDeps, TIM_BRIEF } from "../testing";
import type { DebriefDraft, DebriefInput } from "./draft";
import {
  createDebriefService,
  DEBRIEF_REPLY_MS,
  type DebriefService,
  PENDING_DEBRIEF_MS,
  recapMessage,
} from "./service";

const UID = "u_wearer";
const START = "2026-11-26T10:00:00.000Z";
const WEARER: WearerProfile = { name: "Om Alve", summary: "Builds StudyLoop." };

const TURNS: Turn[] = [
  { speaker: "me", text: "Hi Tim, I'm Om. I built StudyLoop, a study planner.", atMs: 0 },
  {
    speaker: "them",
    text: "Interesting. What made you build it, and who uses it today?",
    atMs: 0,
  },
  { speaker: "me", text: "Students at my university. I'll send you the numbers.", atMs: 0 },
];

const DRAFT: DebriefDraft = {
  outcome: "progress",
  recap: "Tim asked about StudyLoop's users.",
  wentWell: ["You led with StudyLoop"],
  improve: ["Make the ask before he leaves"],
  commitments: [{ owner: "me", text: "Send the numbers" }],
  nextStep: "Email Tim the usage numbers",
  lessons: ["Make the ask in the first two minutes."],
};

type PendingLlm = { input: DebriefInput; resolve(draft: DebriefDraft): void; reject(): void };

let plans: PlanStore;
let ended: Map<string, Conversation>;
let llmCalls: PendingLlm[];
let reachable: boolean;
let profile: Pick<ProfilePort, "wearerProfile" | "playbook">;
let ids: number;
let service: DebriefService;

function conversation(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    uid: UID,
    briefId: TIM_BRIEF.id,
    brief: TIM_BRIEF,
    wearer: WEARER,
    startedAtMs: Date.parse(START) - 3 * 60_000,
    lastActivityMs: Date.parse(START),
    turns: TURNS,
    turnOpen: false,
    cues: [{ cue: { id: "cue-1", kind: "say", text: "Mention StudyLoop." }, atMs: 0 }],
    state: "ended",
    speakerMap: { wearer: 0 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(START) });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  plans = createPlanStore(openDatabase(":memory:"), fakeDeps(START));
  ended = new Map([["conv-1", conversation("conv-1")]]);
  llmCalls = [];
  reachable = true;
  profile = {
    wearerProfile: async () => WEARER,
    playbook: async () => ["Bring numbers."],
  };
  ids = 0;
  service = createDebriefService({
    live: {
      takeEnded: (uid, id) => {
        const found = ended.get(id);
        if (found === undefined || found.uid !== uid) return null;
        ended.delete(id);
        return found;
      },
    },
    llm: {
      debrief: (input) =>
        new Promise((resolve, reject) =>
          llmCalls.push({ input, resolve, reject: () => reject(new Error("boom")) }),
        ),
    },
    profile: {
      wearerProfile: (uid) => profile.wearerProfile(uid),
      playbook: (uid) => profile.playbook(uid),
    },
    plans,
    telegram: { canReachWearer: async () => reachable },
    newId: () => `plan-${++ids}`,
    now: () => new Date(),
    timeZone: "Asia/Dubai",
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function start(id = "conv-1", signal = new AbortController().signal) {
  const sent: ServerMessage[] = [];
  const done = service.run(UID, id, (message) => sent.push(message), signal);
  return { sent, done };
}

async function answer(draft: DebriefDraft = DRAFT): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  const call = llmCalls.at(-1);
  if (call === undefined) throw new Error("no debrief call");
  call.resolve(draft);
  await vi.advanceTimersByTimeAsync(0);
}

const FULL_PLAN: ActionPlan = {
  id: "plan-1",
  kind: "DEBRIEF",
  title: "Debrief: Tim",
  items: [
    {
      id: "save_conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Tim Cook - an internship" },
    },
    {
      id: "update_person",
      enabled: true,
      action: { kind: "NOTION_UPDATE_PERSON", name: "Tim Cook" },
    },
    {
      id: "add_lessons",
      enabled: true,
      action: { kind: "NOTION_ADD_LESSONS", lessons: ["Make the ask in the first two minutes."] },
    },
    {
      id: "tg_recap",
      enabled: true,
      action: {
        kind: "TG_SELF_MESSAGE",
        text: [
          "Debrief: Tim Cook",
          "Outcome: Progress",
          "Tim asked about StudyLoop's users.",
          "Next step: Email Tim the usage numbers",
          "Promised:",
          "- Me: Send the numbers",
        ].join("\n"),
      },
    },
  ],
};

const DEBRIEF: Debrief = { conversationId: "conv-1", ...DRAFT };

describe("debrief service", () => {
  test("an ended conversation yields a debrief and its plan, saved without the transcript", async () => {
    const { sent, done } = start();
    await answer();
    await done;

    expect(sent).toEqual([{ type: "debrief", debrief: DEBRIEF, plan: FULL_PLAN }]);
    expect(llmCalls[0]?.input).toEqual<DebriefInput>({
      goal: "an internship",
      wearer: WEARER,
      brief: TIM_BRIEF,
      playbook: ["Bring numbers."],
      turns: TURNS.map(({ speaker, text }) => ({ speaker, text })),
      cues: [{ id: "cue-1", kind: "say", text: "Mention StudyLoop." }],
      minutes: 3,
    });
    const stored = plans.get(UID, "plan-1");
    expect(stored?.plan).toEqual(FULL_PLAN);
    expect(JSON.stringify(stored)).not.toContain("study planner");
    expect(service.pending(UID, "plan-1")).toEqual({
      uid: UID,
      plan: FULL_PLAN,
      debrief: DEBRIEF,
      brief: TIM_BRIEF,
      goal: "an internship",
      turns: TURNS.map(({ speaker, text }) => ({ speaker, text })),
      minutes: 3,
      startedAt: new Date("2026-11-26T09:57:00.000Z"),
    });
    expect(service.pending("u_other", "plan-1")).toBeNull();
  });

  test.each<[string, Partial<Conversation>]>([
    ["one turn", { turns: [{ speaker: "me", text: "x".repeat(400), atMs: 0 }] }],
    [
      "two turns under 150 characters",
      {
        turns: [
          { speaker: "me", text: "x".repeat(80), atMs: 0 },
          { speaker: "them", text: "y".repeat(69), atMs: 0 },
        ],
      },
    ],
  ])("%s is too short to debrief, with no model call and no plan", async (_label, overrides) => {
    ended.set("conv-1", conversation("conv-1", overrides));
    const { sent, done } = start();
    await done;
    expect(sent).toEqual([{ type: "error", code: "bad_message", message: "Too short to debrief" }]);
    expect(llmCalls).toEqual([]);
    expect(plans.get(UID, "plan-1")).toBeNull();
  });

  test("150 characters over two turns is enough", async () => {
    ended.set(
      "conv-1",
      conversation("conv-1", {
        turns: [
          { speaker: "me", text: "x".repeat(80), atMs: 0 },
          { speaker: "them", text: "y".repeat(70), atMs: 0 },
        ],
      }),
    );
    const { sent, done } = start();
    await answer();
    await done;
    expect(sent.map((message) => message.type)).toEqual(["debrief"]);
  });

  test("an unknown or already taken conversation is not_found", async () => {
    const { sent, done } = start("conv-9");
    await done;
    expect(sent).toEqual([
      { type: "error", code: "not_found", message: "No conversation to debrief" },
    ]);
  });

  test.each<[string, { brief: boolean; lessons: boolean; reachable: boolean }, string[], string]>([
    [
      "everything",
      { brief: true, lessons: true, reachable: true },
      ["save_conversation", "update_person", "add_lessons", "tg_recap"],
      "Debrief: Tim",
    ],
    [
      "no lessons",
      { brief: true, lessons: false, reachable: true },
      ["save_conversation", "update_person", "tg_recap"],
      "Debrief: Tim",
    ],
    [
      "an unreachable wearer",
      { brief: true, lessons: true, reachable: false },
      ["save_conversation", "update_person", "add_lessons"],
      "Debrief: Tim",
    ],
    [
      "no brief",
      { brief: false, lessons: true, reachable: true },
      ["save_conversation", "add_lessons", "tg_recap"],
      "Debrief: conversation",
    ],
    [
      "nothing optional",
      { brief: false, lessons: false, reachable: false },
      ["save_conversation"],
      "Debrief: conversation",
    ],
  ])(
    "with %s the plan has its items in order, all enabled",
    async (_label, flags, items, title) => {
      reachable = flags.reachable;
      ended.set(
        "conv-1",
        conversation("conv-1", flags.brief ? {} : { brief: null, briefId: null }),
      );
      const { sent, done } = start();
      await answer(flags.lessons ? DRAFT : { ...DRAFT, lessons: [] });
      await done;
      const [message] = sent;
      if (message?.type !== "debrief") throw new Error("no debrief");
      expect(message.plan.title).toBe(title);
      expect(message.plan.items.map((item) => [item.id, item.enabled])).toEqual(
        items.map((id) => [id, true]),
      );
    },
  );

  test("with no brief the conversation is titled by date in the relay's zone, and the goal is empty", async () => {
    vi.setSystemTime(new Date("2026-11-26T21:00:00.000Z"));
    ended.set("conv-1", conversation("conv-1", { brief: null, briefId: null }));
    const { sent, done } = start();
    await answer();
    await done;
    const [message] = sent;
    expect(message?.type === "debrief" && message.plan.items[0]?.action).toEqual({
      kind: "NOTION_SAVE_CONVERSATION",
      title: "Conversation on Nov 27",
    });
    expect(llmCalls[0]?.input.goal).toBe("");
    expect(llmCalls[0]?.input.brief).toBeNull();
  });

  test("a wearer profile not loaded during the conversation is read, and a slow playbook is skipped after 3 seconds", async () => {
    ended.set("conv-1", conversation("conv-1", { wearer: null }));
    profile = { wearerProfile: async () => WEARER, playbook: () => new Promise(() => undefined) };
    const { done } = start();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(llmCalls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(llmCalls[0]?.input.wearer).toEqual(WEARER);
    expect(llmCalls[0]?.input.playbook).toEqual([]);
    await answer();
    await done;
  });

  test("a model that never answers yields upstream_failed within 45 seconds and nothing is kept", async () => {
    const { sent, done } = start();
    await vi.advanceTimersByTimeAsync(DEBRIEF_REPLY_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(DEBRIEF_REPLY_MS).toBeLessThan(45_000);
    expect(sent).toEqual([{ type: "error", code: "upstream_failed", message: "Debrief failed" }]);

    llmCalls[0]?.resolve(DRAFT);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    expect(plans.get(UID, "plan-1")).toBeNull();
    expect(service.unsent(UID)).toBeNull();
  });

  test("a failing model call yields upstream_failed at once", async () => {
    const { sent, done } = start();
    await vi.advanceTimersByTimeAsync(0);
    llmCalls[0]?.reject();
    await done;
    expect(sent).toEqual([{ type: "error", code: "upstream_failed", message: "Debrief failed" }]);
  });

  test("the pending debrief is kept for 30 minutes, then dropped", async () => {
    const { done } = start();
    await answer();
    await done;
    await vi.advanceTimersByTimeAsync(PENDING_DEBRIEF_MS - 1);
    expect(service.pending(UID, "plan-1")?.turns).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.pending(UID, "plan-1")).toBeNull();
  });

  test("drop forgets the pending debrief, and only for its owner", async () => {
    const { done } = start();
    await answer();
    await done;
    service.drop("u_other", "plan-1");
    expect(service.pending(UID, "plan-1")).not.toBeNull();
    service.drop(UID, "plan-1");
    expect(service.pending(UID, "plan-1")).toBeNull();
  });

  test("a debrief finished after its session went away is unsent once, newest first", async () => {
    ended.set("conv-2", conversation("conv-2"));
    const gone = new AbortController();
    gone.abort();
    const first = start("conv-1", gone.signal);
    await answer();
    await first.done;
    const second = start("conv-2", gone.signal);
    await answer({ ...DRAFT, recap: "Second." });
    await second.done;
    expect([...first.sent, ...second.sent]).toEqual([]);

    const resent = service.unsent(UID);
    expect(resent?.type === "debrief" && resent.debrief.recap).toBe("Second.");
    expect(service.unsent("u_other")).toBeNull();
    const older = service.unsent(UID);
    expect(older?.type === "debrief" && older.plan.id).toBe("plan-1");
    expect(service.unsent(UID)).toBeNull();
  });

  test("a delivered debrief is never resent", async () => {
    const { done } = start();
    await answer();
    await done;
    expect(service.unsent(UID)).toBeNull();
  });
});

describe("recapMessage", () => {
  test("without a person, next step, or commitments it has three lines", () => {
    expect(
      recapMessage({ ...DEBRIEF, outcome: "missed", nextStep: "", commitments: [] }, null),
    ).toBe("Debrief\nOutcome: Missed\nTim asked about StudyLoop's users.");
  });

  test("stays within 600 characters by dropping whole lines from the end", () => {
    const text = recapMessage(
      {
        ...DEBRIEF,
        commitments: Array.from({ length: 5 }, (_, index) => ({
          owner: index % 2 === 0 ? ("me" as const) : ("them" as const),
          text: `${index} ${"x".repeat(88)}`,
        })),
      },
      "Tim Cook",
    );
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text.split("\n")).toEqual([
      "Debrief: Tim Cook",
      "Outcome: Progress",
      "Tim asked about StudyLoop's users.",
      "Next step: Email Tim the usage numbers",
      "Promised:",
      `- Me: 0 ${"x".repeat(88)}`,
      `- Them: 1 ${"x".repeat(88)}`,
      `- Me: 2 ${"x".repeat(88)}`,
      `- Them: 3 ${"x".repeat(88)}`,
    ]);
  });
});
