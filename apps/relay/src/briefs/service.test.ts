import type { Brief, ResearchStep, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import { openDatabase } from "../db/database";
import type { GroundingPort } from "../ports/grounding";
import { createRuleBasedLlm, type LlmPort } from "../ports/llm";
import {
  createFakeProfile,
  createFakeResearch,
  createFakeSocial,
  createResearchScript,
  type Finding,
  type ProfilePort,
  type ResearchScriptControl,
} from "../ports/research";
import { type BriefStore, createBriefStore } from "../stores/briefs";
import { type ContactStore, createContactStore } from "../stores/contacts";
import { ELENA, fakeDeps, TIM_PAGE, TIM_POST, TIM_PROFILE_FINDING, TIM_TWEET } from "../testing";
import type { BriefDraft } from "./draft";
import {
  type BriefIntent,
  type CoverageCounts,
  coverageOf,
  createBriefService,
  IF_ASKED_TIMEOUT_MS,
  sourcesOf,
} from "./service";

const UID = "u_wearer";
const NOW = "2026-11-26T09:30:00.000Z";
const TIMEOUT_MS = 700;
const TIM: BriefIntent = {
  kind: "BRIEF",
  person: "Tim Cook",
  company: "Apple",
  goal: "an internship",
};
const SOURCE_STEPS = ["profile", "playbook", "people", "posts", "web", "x"] as const;

const STARTED: ServerMessage[] = [
  { type: "research_progress", step: "profile", status: "started", detail: "Reading your profile" },
  {
    type: "research_progress",
    step: "playbook",
    status: "started",
    detail: "Reading your playbook",
  },
  { type: "research_progress", step: "people", status: "started", detail: "Finding their profile" },
  { type: "research_progress", step: "posts", status: "started", detail: "Reading their posts" },
  { type: "research_progress", step: "web", status: "started", detail: "Searching the web" },
  { type: "research_progress", step: "x", status: "started", detail: "Checking X" },
];

const TIM_DONE: ServerMessage[] = [
  { type: "research_progress", step: "profile", status: "done", detail: "Profile loaded" },
  { type: "research_progress", step: "playbook", status: "done", detail: "2 lessons" },
  { type: "research_progress", step: "people", status: "done", detail: "LinkedIn profile found" },
  { type: "research_progress", step: "posts", status: "done", detail: "2 recent posts" },
  { type: "research_progress", step: "web", status: "done", detail: "1 page" },
  { type: "research_progress", step: "x", status: "done", detail: "2 posts on X" },
];

const WRITING: ServerMessage[] = [
  { type: "research_progress", step: "writing", status: "started", detail: "Writing your brief" },
  { type: "research_progress", step: "writing", status: "done", detail: "Brief ready" },
];

let script: ResearchScriptControl;
let contacts: ContactStore;
let store: BriefStore;
let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const db = openDatabase(":memory:");
  const deps = fakeDeps(NOW);
  script = createResearchScript();
  contacts = createContactStore(db, deps);
  contacts.upsert(UID, ELENA);
  store = createBriefStore(db);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function service(
  llm: LlmPort = createRuleBasedLlm(),
  profile = createFakeProfile(script),
  grounding: GroundingPort | null = null,
) {
  return createBriefService({
    profile,
    research: createFakeResearch(script),
    social: createFakeSocial(script),
    llm,
    grounding,
    contacts,
    briefs: store,
    now: () => new Date(NOW),
    newId: () => "brief_1",
    timeouts: { sourceMs: TIMEOUT_MS },
  });
}

function start(
  intent: BriefIntent = TIM,
  llm?: LlmPort,
  profile?: ProfilePort,
  grounding?: GroundingPort,
) {
  const sent: ServerMessage[] = [];
  const controller = new AbortController();
  const briefs = service(llm, profile, grounding);
  const done = briefs.run(UID, intent, (message) => sent.push(message), controller.signal);
  return { sent, done, controller, briefs };
}

function progressOf(sent: readonly ServerMessage[], step: ResearchStep) {
  return sent.flatMap((message) =>
    message.type === "research_progress" && message.step === step
      ? [`${message.status}: ${message.detail}`]
      : [],
  );
}

function briefOf(sent: readonly ServerMessage[]): Brief | undefined {
  const last = sent.at(-1);
  return last?.type === "brief" ? last.brief : undefined;
}

// Each brief message, as its id and its prepared answers.
function briefsSent(sent: readonly ServerMessage[]) {
  return sent.flatMap((message) =>
    message.type === "brief" ? [{ id: message.brief.id, ifAsked: message.brief.ifAsked }] : [],
  );
}

describe("brief service run", () => {
  test("a profile found on another site than LinkedIn is reported as a profile", async () => {
    const briefs = createBriefService({
      profile: createFakeProfile(script),
      research: {
        ...createFakeResearch(script),
        person: async () => ({
          headline: "Executive chair of Apple",
          finding: {
            title: "Tim Cook",
            url: "https://apple.com/leadership/tim-cook",
            text: "Tim Cook is executive chair of Apple.",
            label: "apple.com",
          },
        }),
      },
      social: createFakeSocial(script),
      llm: createRuleBasedLlm(),
      grounding: null,
      contacts,
      briefs: store,
      now: () => new Date(NOW),
      newId: () => "brief_1",
      timeouts: { sourceMs: TIMEOUT_MS },
    });
    const sent: ServerMessage[] = [];
    await briefs.run(UID, TIM, (message) => sent.push(message), new AbortController().signal);
    expect(progressOf(sent, "people")).toEqual([
      "started: Finding their profile",
      "done: Profile found",
    ]);
  });

  test("starts all six sources at once, reports each, writes, then sends and stores the brief", async () => {
    const { sent, done, briefs } = start();
    expect(sent).toEqual(STARTED);
    await done;

    expect(sent.slice(0, -2)).toEqual([...STARTED, ...TIM_DONE, ...WRITING]);
    expect(sent.at(-2)).toEqual({ type: "brief", brief: { ...briefOf(sent), ifAsked: [] } });
    const brief = briefOf(sent);
    expect(brief).toMatchObject({
      id: "brief_1",
      person: { name: "Tim Cook", company: "Apple", headline: "CEO of Apple" },
      goal: "an internship",
      ask: "Could we talk about an internship?",
      lessons: [
        "Lead with something you built, not your resume.",
        "Ask one specific question before you make the ask.",
      ],
      coverage: "rich",
      createdAt: NOW,
      ifAsked: [
        {
          question: "Why should I help you?",
          answer: "Ask what they need first",
        },
        {
          question: "Tell me about yourself.",
          answer: "Computer science student at University",
        },
      ],
    });
    expect(brief?.hooks.map((hook) => hook.source)).toEqual([
      "X, Nov 21",
      "LinkedIn, Nov 18",
      "X, Nov 10",
      "LinkedIn, Nov 4",
    ]);
    expect(brief?.sources.map((source) => source.url)).toEqual([
      "https://www.linkedin.com/in/tim-cook-apple",
      "https://x.com/tim_cook/status/1991000000000000001",
      "https://www.linkedin.com/posts/tim-cook-apple_swift-student-challenge-activity-7401",
      "https://x.com/tim_cook/status/1988000000000000002",
      "https://www.linkedin.com/posts/tim-cook-apple_developer-academy-activity-7398",
      "https://news.example.com/2026/10/tim-cook-early-career-engineers",
    ]);
    expect(briefs.get(UID, "brief_1")).toEqual(brief);
    expect(briefs.get("u_other", "brief_1")).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  test("passes the wearer's own record of the person to the writer", async () => {
    const { sent, done } = start({
      kind: "BRIEF",
      person: "Elena Volkova",
      company: "TonX",
      goal: "a Demo Day slot",
    });
    await done;
    expect(briefOf(sent)?.history).toEqual([
      'TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
      "Prefers a short email first",
    ]);
  });

  test("failing sources report Unavailable and the brief is written from the rest", async () => {
    script.set({ fail: ["posts", "x"] });
    const { sent, done } = start();
    await done;

    expect([progressOf(sent, "posts"), progressOf(sent, "x")]).toEqual([
      ["started: Reading their posts", "failed: Unavailable"],
      ["started: Checking X", "failed: Unavailable"],
    ]);
    expect(briefOf(sent)).toMatchObject({
      coverage: "partial",
      hooks: [expect.objectContaining({ source: "Interview, Oct 2" })],
    });
    expect(warn.mock.calls).toEqual([
      ["[relay] research source failed: Error"],
      ["[relay] research source failed: Error"],
    ]);
  });

  test("a hanging source reports Timed out after the source timeout and the brief still arrives", async () => {
    script.set({ hang: ["people"] });
    const { sent, done } = start();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(progressOf(sent, "people")).toEqual(["started: Finding their profile"]);
    expect(briefOf(sent)).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(progressOf(sent, "people")).toEqual([
      "started: Finding their profile",
      "failed: Timed out",
    ]);
    expect(briefOf(sent)).toMatchObject({
      person: { name: "Tim Cook", company: "Apple", headline: "Tim Cook at Apple" },
      coverage: "partial",
    });
  });

  test("a missing profile and playbook still yield a brief", async () => {
    script.set({ fail: ["profile"], hang: ["playbook"] });
    const { sent, done } = start();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await done;
    expect([progressOf(sent, "profile"), progressOf(sent, "playbook")]).toEqual([
      ["started: Reading your profile", "failed: Unavailable"],
      ["started: Reading your playbook", "failed: Timed out"],
    ]);
    expect(briefOf(sent)).toMatchObject({
      angle: ["Add your profile in Notion for a tailored angle"],
      lessons: [],
      coverage: "rich",
    });
  });

  test("someone with no public footprint gets a thin brief with no hooks or sources", async () => {
    const { sent, done } = start({
      kind: "BRIEF",
      person: "Zed Nobody",
      company: "Nowhere",
      goal: "to say hello",
    });
    await done;
    expect(sent.filter((message) => message.type === "research_progress").slice(6, 12)).toEqual([
      { type: "research_progress", step: "profile", status: "done", detail: "Profile loaded" },
      { type: "research_progress", step: "playbook", status: "done", detail: "2 lessons" },
      { type: "research_progress", step: "people", status: "done", detail: "No profile found" },
      { type: "research_progress", step: "posts", status: "done", detail: "No posts found" },
      { type: "research_progress", step: "web", status: "done", detail: "No pages found" },
      { type: "research_progress", step: "x", status: "done", detail: "No posts on X" },
    ]);
    expect(briefOf(sent)).toMatchObject({
      person: { headline: "Zed Nobody at Nowhere" },
      hooks: [],
      sources: [],
      opener: "Hi Zed, I'm Demo.",
      coverage: "thin",
    });
  });

  test("an abort while sources run sends nothing more and stores nothing", async () => {
    script.set({ delayMs: 300 });
    const { sent, done, controller, briefs } = start();
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(sent).toEqual(STARTED);
    expect(briefs.get(UID, "brief_1")).toBeNull();
  });

  test("an abort while the brief is written sends nothing more and stores nothing", async () => {
    let finish: (draft: BriefDraft) => void = () => undefined;
    const llm: LlmPort = {
      ...createRuleBasedLlm(),
      writeBrief: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    };
    const { sent, done, controller, briefs } = start(TIM, llm);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toEqual(WRITING[0]);

    controller.abort();
    finish(
      await createRuleBasedLlm().writeBrief({
        person: "Tim Cook",
        company: "Apple",
        goal: "",
        today: "2026-11-26",
        profile: null,
        playbook: [],
        record: null,
        personFinding: null,
        posts: [],
        web: [],
        social: [],
      }),
    );
    await done;
    expect(sent).toEqual([...STARTED, ...TIM_DONE, WRITING[0]]);
    expect(briefs.get(UID, "brief_1")).toBeNull();
  });

  describe("prepared answers", () => {
    const ANSWER = { question: "Why an intern?", answer: "StudyLoop has 1,200 weekly users." };
    const OTHER = { question: "Why Apple?", answer: "I want to learn how Apple ships." };
    const later = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

    // The brief takes a second to write and the answers `answersMs` from the same start.
    function timed(answersMs: number, answers = [ANSWER]) {
      const calls: string[] = [];
      const rules = createRuleBasedLlm();
      const llm: LlmPort = {
        ...rules,
        writeBrief: async (input) => {
          calls.push("writeBrief");
          return later(1_000, await rules.writeBrief(input));
        },
        prepareAnswers: async () => {
          calls.push("prepareAnswers");
          return later(answersMs, answers);
        },
      };
      return { llm, calls };
    }

    test("are asked for alongside the brief, before it is written", async () => {
      const { llm, calls } = timed(500);
      const { sent, done } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(0);
      expect([calls, sent.at(-1)]).toEqual([["prepareAnswers", "writeBrief"], WRITING[0]]);
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      expect(briefsSent(sent)).toEqual([
        { id: "brief_1", ifAsked: [] },
        { id: "brief_1", ifAsked: [ANSWER] },
      ]);
    });

    test("the brief goes out when it is written, with none, and again with them when they arrive", async () => {
      const { llm } = timed(8_000);
      const { sent, done, briefs } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(briefsSent(sent)).toEqual([{ id: "brief_1", ifAsked: [] }]);
      expect(sent.at(-2)).toEqual(WRITING[1]);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([]);

      await vi.advanceTimersByTimeAsync(6_999);
      expect(briefsSent(sent)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(briefsSent(sent)).toEqual([
        { id: "brief_1", ifAsked: [] },
        { id: "brief_1", ifAsked: [ANSWER] },
      ]);
      const [first, second] = sent.filter((message) => message.type === "brief");
      expect(second).toEqual({
        type: "brief",
        brief: { ...(first?.type === "brief" ? first.brief : {}), ifAsked: [ANSWER] },
      });
      expect(briefs.get(UID, "brief_1")).toEqual(briefOf(sent));
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([ANSWER]);
    });

    test.each([
      [IF_ASKED_TIMEOUT_MS - 1, 2],
      [IF_ASKED_TIMEOUT_MS + 1, 1],
    ])("answers %i ms after the start make %i brief messages", async (ms, messages) => {
      const { llm } = timed(ms);
      const { sent, done, briefs } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(IF_ASKED_TIMEOUT_MS + 1_000);
      await done;
      expect(briefsSent(sent)).toHaveLength(messages);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual(messages === 2 ? [ANSWER] : []);
    });

    test("given up after the timeout, the first brief stands alone, with a warning", async () => {
      const { llm } = timed(IF_ASKED_TIMEOUT_MS + 1);
      const { sent, done, briefs } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(IF_ASKED_TIMEOUT_MS);
      await done;
      expect(briefsSent(sent)).toEqual([{ id: "brief_1", ifAsked: [] }]);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([]);
      expect(warn.mock.calls).toEqual([["[relay] prepared answers gave up after 20000 ms"]]);
    });

    test("a failed answers call, which comes back empty, leaves the first brief alone", async () => {
      const { llm } = timed(3_000, []);
      const { sent, done, briefs } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(3_000);
      await done;
      expect(briefsSent(sent)).toEqual([{ id: "brief_1", ifAsked: [] }]);
      expect(sent.at(-2)).toEqual(WRITING[1]);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([]);
    });

    test("that repeat the brief's ask are dropped", async () => {
      const { llm } = timed(0, [
        { question: "What do you want?", answer: "Could we talk about an internship?" },
        ANSWER,
      ]);
      const { sent, done } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      expect(briefOf(sent)?.ifAsked).toEqual([ANSWER]);
    });

    test("go through the grounding check with the wearer's profile and goal, and only what it keeps is sent", async () => {
      const checked: Array<[string | null, string, string[]]> = [];
      const grounding: GroundingPort = {
        warm: () => undefined,
        supported: async (profile, goal, items) => {
          checked.push([profile?.name ?? null, goal, items.map((item) => item.question)]);
          return later(
            350,
            items.filter((item) => item.question !== OTHER.question),
          );
        },
      };
      const { llm } = timed(2_000, [ANSWER, OTHER]);
      const { sent, done } = start(TIM, llm, undefined, grounding);
      await vi.advanceTimersByTimeAsync(2_349);
      expect(briefsSent(sent)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(checked).toEqual([["Demo Wearer", "an internship", ["Why an intern?", "Why Apple?"]]]);
      expect(briefsSent(sent)).toEqual([
        { id: "brief_1", ifAsked: [] },
        { id: "brief_1", ifAsked: [ANSWER] },
      ]);
    });

    test("that the grounding check drops entirely send nothing more", async () => {
      const grounding: GroundingPort = { warm: () => undefined, supported: async () => [] };
      const { llm } = timed(2_000);
      const { sent, done, briefs } = start(TIM, llm, undefined, grounding);
      await vi.advanceTimersByTimeAsync(2_000);
      await done;
      expect(briefsSent(sent)).toEqual([{ id: "brief_1", ifAsked: [] }]);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([]);
    });

    test("after an abort that follows the brief, are stored but not sent", async () => {
      const { llm } = timed(5_000);
      const { sent, done, controller, briefs } = start(TIM, llm);
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      await vi.advanceTimersByTimeAsync(4_000);
      await done;
      expect(briefsSent(sent)).toEqual([{ id: "brief_1", ifAsked: [] }]);
      expect(briefs.get(UID, "brief_1")?.ifAsked).toEqual([ANSWER]);
    });
  });

  test.each([
    ["the rule-based writer", createRuleBasedLlm()],
    [
      "a model that copies some lines with their date and name",
      {
        ...createRuleBasedLlm(),
        writeBrief: async (input) => ({
          ...(await createRuleBasedLlm().writeBrief(input)),
          lessons: [
            "Nov 26 (Satya Nadella): Lead with the data.",
            "Lead with the data.",
            "Ask one specific question first.",
          ],
        }),
      } satisfies LlmPort,
    ],
  ])(
    "the brief keeps playbook lessons without their date and name, from %s",
    async (_label, llm) => {
      const profile: ProfilePort = {
        ...createFakeProfile(script),
        playbook: async () => [
          "Nov 26 (Satya Nadella): Lead with the data.",
          "Ask one specific question first.",
        ],
      };
      const { sent, done } = start(TIM, llm, profile);
      await vi.advanceTimersByTimeAsync(0);
      await done;
      expect(briefOf(sent)?.lessons).toEqual([
        "Lead with the data.",
        "Ask one specific question first.",
      ]);
    },
  );

  test("the brief carries the company line and the beliefs its writer found, and none from the rules", async () => {
    const llm = {
      ...createRuleBasedLlm(),
      writeBrief: async (input) => {
        const draft = await createRuleBasedLlm().writeBrief(input);
        return {
          ...draft,
          person: { ...draft.person, companyLine: "Apple designs phones and computers." },
          beliefs: ["Believes privacy is a human right"],
        };
      },
    } satisfies LlmPort;
    const written = start(TIM, llm);
    await vi.advanceTimersByTimeAsync(0);
    await written.done;
    expect(briefOf(written.sent)).toMatchObject({
      person: { companyLine: "Apple designs phones and computers." },
      beliefs: ["Believes privacy is a human right"],
    });

    const rules = start();
    await vi.advanceTimersByTimeAsync(0);
    await rules.done;
    expect(briefOf(rules.sent)?.person).not.toHaveProperty("companyLine");
    expect(briefOf(rules.sent)?.beliefs).toEqual([]);
  });

  test("an already aborted signal starts nothing", async () => {
    const sent: ServerMessage[] = [];
    const controller = new AbortController();
    controller.abort();
    await service().run(UID, TIM, (message) => sent.push(message), controller.signal);
    expect(sent).toEqual([]);
  });

  test.each(SOURCE_STEPS)("a failing %s source never rejects the pipeline", async (step) => {
    script.set({ fail: [step] });
    const { sent, done } = start();
    await expect(done).resolves.toBeUndefined();
    expect(progressOf(sent, step).at(-1)).toBe("failed: Unavailable");
    expect(briefOf(sent)?.id).toBe("brief_1");
  });
});

describe("coverageOf", () => {
  test.each<[CoverageCounts, string]>([
    [{ person: true, postsAndSocial: 2, web: 1 }, "rich"],
    [{ person: true, postsAndSocial: 5, web: 3 }, "rich"],
    [{ person: true, postsAndSocial: 1, web: 1 }, "partial"],
    [{ person: true, postsAndSocial: 2, web: 0 }, "partial"],
    [{ person: true, postsAndSocial: 0, web: 0 }, "thin"],
    [{ person: true, postsAndSocial: 0, web: 1 }, "partial"],
    [{ person: true, postsAndSocial: 1, web: 0 }, "partial"],
    [{ person: false, postsAndSocial: 0, web: 0 }, "thin"],
    [{ person: false, postsAndSocial: 1, web: 0 }, "thin"],
    [{ person: false, postsAndSocial: 0, web: 1 }, "thin"],
    [{ person: false, postsAndSocial: 1, web: 1 }, "partial"],
    [{ person: false, postsAndSocial: 4, web: 2 }, "partial"],
  ])("%j is %s", (counts, expected) => {
    expect(coverageOf(counts)).toBe(expected);
  });
});

describe("sourcesOf", () => {
  const finding = (n: number, publishedAt?: string): Finding => ({
    title: `Page ${n}`,
    url: `https://example.com/${n}`,
    text: "Text.",
    label: `Label ${n}`,
    ...(publishedAt === undefined ? {} : { publishedAt }),
  });

  test("puts the person first, then newest first, with undated pages last", () => {
    expect(sourcesOf(TIM_PROFILE_FINDING, [TIM_PAGE, finding(1), TIM_POST, TIM_TWEET])).toEqual([
      { title: "Tim Cook | LinkedIn", url: "https://www.linkedin.com/in/tim" },
      { title: "Tim Cook on X", url: "https://x.com/tim_cook/status/1" },
      {
        title: "Tim Cook on LinkedIn: Swift Student Challenge",
        url: "https://www.linkedin.com/posts/tim-1",
      },
      { title: "Tim Cook on early-career engineers", url: "https://news.example.com/tim" },
      { title: "Page 1", url: "https://example.com/1" },
    ]);
  });

  test("drops repeated urls, keeping the first, and keeps at most 8", () => {
    const repeated = {
      ...TIM_PROFILE_FINDING.finding,
      title: "Tim again",
      publishedAt: "2026-11-30",
    };
    const many = Array.from({ length: 10 }, (_, n) => finding(n, `2026-11-${10 + n}`));
    expect(sourcesOf(TIM_PROFILE_FINDING, [repeated, finding(9, "2026-12-01"), ...many])).toEqual([
      { title: "Tim Cook | LinkedIn", url: "https://www.linkedin.com/in/tim" },
      { title: "Page 9", url: "https://example.com/9" },
      { title: "Page 8", url: "https://example.com/8" },
      { title: "Page 7", url: "https://example.com/7" },
      { title: "Page 6", url: "https://example.com/6" },
      { title: "Page 5", url: "https://example.com/5" },
      { title: "Page 4", url: "https://example.com/4" },
      { title: "Page 3", url: "https://example.com/3" },
    ]);
  });

  test("without a person finding it starts with the newest page", () => {
    expect(sourcesOf(null, [TIM_PAGE, TIM_POST])).toEqual([
      {
        title: "Tim Cook on LinkedIn: Swift Student Challenge",
        url: "https://www.linkedin.com/posts/tim-1",
      },
      { title: "Tim Cook on early-career engineers", url: "https://news.example.com/tim" },
    ]);
  });
});
