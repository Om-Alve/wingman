import {
  type ActionPlan,
  BRIEF_LIMITS,
  type Brief,
  CUE_MAX_CHARS,
  DEBRIEF_LIMITS,
  type Debrief,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  IF_ASKED_LIMITS,
  type ResearchStep,
  togglePlanItem,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { diffPage } from "../display/page-spec";
import { FIXTURE_IF_ASKED } from "../relay/fixture-link";
import { homeBody, render } from "./render";
import type {
  AppState,
  BriefScreen,
  CountdownScreen,
  DebriefScreen,
  LiveScreen,
  PreviewScreen,
  ResearchEntry,
  ResearchingScreen,
  Screen,
} from "./state";
import { relativeDay } from "./state";
import {
  NO_MEETING,
  NOW_MS,
  RADAR,
  RECENT,
  RECENT_ONLY,
  SAVE_PLAN,
  shown,
  stateOn,
  WITH_RECENT,
} from "./test-fixtures";
import { BODY_LINES, LINE_CHARS } from "./text";

function lens(state: AppState) {
  const [title, body, hint] = render(state).texts.map((box) => box.content);
  return { title, body: body?.split("\n"), hint };
}

const HOME_HINT = "Tap choose  Hold speak  2xTap exit";
const NO_MEETING_LINE = "Say who you are about to meet and what you want.";

describe("home", () => {
  test("with a next meeting and recent talks, every line fits: next, last, and four items", () => {
    expect(lens(stateOn({ kind: "home", cursor: 0 }, { radar: WITH_RECENT }))).toEqual({
      title: "BACKCHANNEL",
      body: [
        "NEXT (8m): ALEX CHEN - SEQUOIA",
        "Last: Elena - Progress",
        "> Brief Alex",
        "  Speak",
        "  Coach me now",
        "  Recent talks (3)",
      ],
      hint: HOME_HINT,
    });
  });

  test("with a next meeting only there is no Last line and no Recent talks", () => {
    expect(lens(stateOn({ kind: "home", cursor: 2 })).body).toEqual([
      "NEXT (8m): ALEX CHEN - SEQUOIA",
      "  Brief Alex",
      "  Speak",
      "> Coach me now",
    ]);
  });

  test("with recent talks only, the first line asks who the wearer is about to meet", () => {
    expect(lens(stateOn({ kind: "home", cursor: 2 }, { radar: RECENT_ONLY })).body).toEqual([
      NO_MEETING_LINE,
      "Last: Elena - Progress",
      "  Speak",
      "  Coach me now",
      "> Recent talks (3)",
    ]);
  });

  test("with neither, it is the prompt and two items", () => {
    expect(lens(stateOn({ kind: "home", cursor: 0 }, { radar: NO_MEETING }))).toEqual({
      title: "BACKCHANNEL",
      body: [NO_MEETING_LINE, "> Speak", "  Coach me now"],
      hint: HOME_HINT,
    });
  });

  test.each([
    ["achieved", "Got it"],
    ["progress", "Progress"],
    ["missed", "Missed"],
    ["unclear", "Unclear"],
  ] as const)("the Last line labels %s as %s", (outcome, label) => {
    const [latest] = RECENT;
    if (latest === undefined) throw new Error("no recent talk");
    const radar = { ...RADAR, recent: [{ ...latest, outcome }] };
    expect(lens(stateOn({ kind: "home", cursor: 0 }, { radar })).body?.[1]).toBe(
      `Last: Elena - ${label}`,
    );
  });

  test("the fit rule drops the Last line first", () => {
    const menu = ["> A", "  B", "  C", "  D", "  E", "  F"];
    expect(homeBody("NEXT", "Last: Elena - Progress", menu)).toEqual(["NEXT", ...menu]);
    expect(homeBody("NEXT", "Last: Elena - Progress", menu.slice(0, 5))).toEqual([
      "NEXT",
      "Last: Elena - Progress",
      ...menu.slice(0, 5),
    ]);
    expect(homeBody("NEXT", null, menu)).toEqual(["NEXT", ...menu]);
  });

  test("minutes round to the nearest minute and read now once the meeting starts", () => {
    const at = (offsetMs: number) =>
      lens(stateOn({ kind: "home", cursor: 0 }, { nowMs: NOW_MS + offsetMs })).body?.[0];
    expect(at(-20_000)).toBe("NEXT (8m): ALEX CHEN - SEQUOIA");
    expect(at(5 * 60_000)).toBe("NEXT (3m): ALEX CHEN - SEQUOIA");
    expect(at(8 * 60_000)).toBe("NEXT (now): ALEX CHEN - SEQUOIA");
    expect(at(9 * 60_000)).toBe("NEXT (now): ALEX CHEN - SEQUOIA");
  });

  test("with every item and five staged briefs, the two newest show and the menu still fits", () => {
    const staged = ["Tim Cook", "Maximiliana Konstantinopoulou-Abernathy", "C", "D", "E"].map(
      (name, index) => ({
        briefId: `brief-${index}`,
        name,
        company: "Apple",
        headline: "CEO at Apple",
        goal: "",
        createdAt: "2026-11-25T09:58:00.000Z",
      }),
    );
    const { body } = lens(
      stateOn({ kind: "home", cursor: 1 }, { radar: { ...WITH_RECENT, staged } }),
    );
    expect(body).toEqual([
      "NEXT (8m): ALEX CHEN - SEQUOIA",
      "  Brief Alex",
      "> Ready: Tim Cook",
      "  Ready: Maximiliana Konstantinopoulou-Abernathy",
      "  Speak",
      "  Coach me now",
      "  Recent talks (3)",
    ]);
    expect(body?.length).toBe(BODY_LINES);
    expect(body?.every((line) => line.length <= LINE_CHARS)).toBe(true);
  });

  test("a staged name too long for the line is cut with an ellipsis", () => {
    const staged = [
      {
        briefId: "brief-long",
        name: "Bartholomew Alexander Fitzgerald-Montgomery Worthington III",
        company: "",
        headline: "Investor",
        goal: "",
        createdAt: "2026-11-25T09:58:00.000Z",
      },
    ];
    const { body } = lens(
      stateOn({ kind: "home", cursor: 0 }, { radar: { ...NO_MEETING, staged } }),
    );
    expect(body?.[1]).toBe("> Ready: Bartholomew Alexander Fitzgerald-Montgomery...");
    expect(body?.every((line) => line.length <= LINE_CHARS)).toBe(true);
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn({ kind: "home", cursor: 0 }, { notice: "Relay down" })).hint).toBe(
      "Relay down",
    );
  });
});

describe("recent talks", () => {
  test("lists each talk with its outcome and relative day, cursor on the second", () => {
    expect(lens(stateOn({ kind: "recent", cursor: 1 }, { radar: WITH_RECENT }))).toEqual({
      title: "RECENT TALKS (3)",
      body: ["  Elena - Progress  today", "> Tim - Got it  yesterday", "  Satya - Missed  Nov 20"],
      hint: "Scroll talks  2xTap back",
    });
  });

  test("an empty list says so", () => {
    expect(lens(stateOn({ kind: "recent", cursor: 0 })).body).toEqual(["No talks yet"]);
  });

  test.each([
    ["2026-11-25T00:00:00.000Z", "today"],
    ["2026-11-24T23:59:59.999Z", "yesterday"],
    ["2026-11-24T00:00:00.000Z", "yesterday"],
    ["2026-11-23T23:59:59.999Z", "Nov 23"],
    ["2025-12-31T12:00:00.000Z", "Dec 31"],
  ])("a talk at %s reads %s", (atIso, day) => {
    expect(relativeDay(atIso, NOW_MS)).toBe(day);
  });
});

describe("listening", () => {
  const from = { kind: "home", cursor: 0 } as const;

  test("recording with no transcript asks for speech", () => {
    expect(
      lens(stateOn({ kind: "listening", phase: "recording", transcript: "", returnTo: from })),
    ).toEqual({ title: "LISTENING", body: ["Speak now"], hint: "Tap stop  2xTap cancel" });
  });

  test("thinking shows the transcript", () => {
    expect(
      lens(
        stateOn({
          kind: "listening",
          phase: "thinking",
          transcript: "Elena from TonX",
          returnTo: from,
        }),
      ),
    ).toEqual({ title: "THINKING", body: ["Elena from TonX"], hint: "2xTap cancel" });
  });

  test("thinking with no transcript does not ask for speech", () => {
    expect(
      lens(stateOn({ kind: "listening", phase: "thinking", transcript: "", returnTo: from })).body,
    ).toEqual(["One moment"]);
  });
});

const researchingOf = (steps: ResearchEntry[]): ResearchingScreen => ({
  kind: "researching",
  steps,
  returnTo: { kind: "home", cursor: 0 },
});

const started = (step: ResearchStep): ResearchEntry => ({ step, status: "started", detail: "" });

const SOURCES_STARTED = (["profile", "playbook", "people", "posts", "web", "x"] as const).map(
  started,
);

describe("researching", () => {
  test("every source started shows an ellipsis for each", () => {
    expect(lens(stateOn(researchingOf(SOURCES_STARTED)))).toEqual({
      title: "RESEARCHING",
      body: [
        "Your profile: ...",
        "Your playbook: ...",
        "LinkedIn: ...",
        "Recent posts: ...",
        "Web: ...",
        "X: ...",
      ],
      hint: "2xTap cancel",
    });
  });

  test("halfway it shows details for finished and failed steps, and writing last", () => {
    const steps: ResearchEntry[] = [
      { step: "writing", status: "started", detail: "" },
      { step: "profile", status: "done", detail: "Skills, resume, 3 projects" },
      { step: "people", status: "done", detail: "Profile found" },
      started("posts"),
      { step: "x", status: "failed", detail: "Unavailable" },
      { step: "web", status: "skipped", detail: "" },
    ];
    expect(lens(stateOn(researchingOf(steps)))).toEqual({
      title: "RESEARCHING",
      body: [
        "Your profile: Skills, resume, 3 projects",
        "LinkedIn: Profile found",
        "Recent posts: ...",
        "X: Unavailable",
        "Web: skipped",
        "Writing brief: ...",
      ],
      hint: "2xTap cancel",
    });
  });

  test("when done every step has its detail", () => {
    const steps: ResearchEntry[] = [
      { step: "profile", status: "done", detail: "Skills, resume, 3 projects" },
      { step: "playbook", status: "done", detail: "1 lesson" },
      { step: "people", status: "done", detail: "Profile found" },
      { step: "posts", status: "done", detail: "4 posts this month" },
      { step: "web", status: "done", detail: "3 articles" },
      { step: "x", status: "done", detail: "12 recent posts" },
      { step: "writing", status: "done", detail: "Ready" },
    ];
    expect(lens(stateOn(researchingOf(steps)))).toEqual({
      title: "RESEARCHING",
      body: [
        "Your profile: Skills, resume, 3 projects",
        "Your playbook: 1 lesson",
        "LinkedIn: Profile found",
        "Recent posts: 4 posts this month",
        "Web: 3 articles",
        "X: 12 recent posts",
        "Writing brief: Ready",
      ],
      hint: "2xTap cancel",
    });
  });
});

const briefOf = (brief: Brief, page: number): BriefScreen => ({
  kind: "brief",
  brief,
  page,
  returnTo: { kind: "home", cursor: 0 },
});

const BRIEF_HINT = "Tap live  Scroll pages  Hold speak  2xTap back";

describe("brief", () => {
  test.each([
    [
      0,
      "ELENA VOLKOVA - TONX 1/4",
      [
        "Runs ecosystem and Demo Day selection at TonX, the TON",
        "accelerator",
        "Goal: get a Demo Day slot",
        "- Posted that TonX Demo Day wants hardware teams with",
        "  real users (LinkedIn, Nov 18)",
        "- Said on a panel that wearables are the next app",
        "  surface (TOKEN2049 talk, Sep 19)...",
      ],
    ],
    [
      1,
      "ELENA VOLKOVA - TONX 2/4",
      [
        "YOUR ANGLE",
        "- You shipped a mobile app with 1,200 weekly users, the",
        "  kind of traction she asks for",
        "- Your G2 plugin is a wearable app, the surface she",
        "  called next",
      ],
    ],
    [
      2,
      "ELENA VOLKOVA - TONX 3/4",
      [
        "OPEN WITH",
        "Elena, you said wearables are the next app surface. I",
        "built one on G2.",
        "",
        "ASK",
        "Can we get a five-minute slot at TonX Demo Day in",
        "December?",
      ],
    ],
    [
      3,
      "ELENA VOLKOVA - TONX 4/4",
      [
        "AVOID",
        "- Do not lead with the token idea; she dislikes",
        "  token-first pitches",
        "FROM YOUR PLAYBOOK",
        "- Led with the demo, not the deck. The partner asked a",
        "  follow-up.",
        "Research: rich, 3 sources",
      ],
    ],
  ])("page %i of the fixture brief", (page, title, body) => {
    expect(lens(stateOn(briefOf(FIXTURE_BRIEF, page)))).toEqual({ title, body, hint: BRIEF_HINT });
  });

  test("a brief with every optional part empty keeps the headline, opener, and coverage", () => {
    const bare: Brief = {
      ...FIXTURE_BRIEF,
      person: { name: "Elena Volkova", company: "", headline: "Runs ecosystem at TonX" },
      goal: "",
      hooks: [],
      history: [],
      angle: [],
      opener: "Hi Elena.",
      ask: "",
      avoid: [],
      lessons: [],
      sources: [],
      coverage: "thin",
    };
    expect([0, 1, 2, 3].map((page) => lens(stateOn(briefOf(bare, page))))).toEqual([
      { title: "ELENA VOLKOVA 1/4", body: ["Runs ecosystem at TonX"], hint: BRIEF_HINT },
      { title: "ELENA VOLKOVA 2/4", body: ["YOUR ANGLE"], hint: BRIEF_HINT },
      { title: "ELENA VOLKOVA 3/4", body: ["OPEN WITH", "Hi Elena."], hint: BRIEF_HINT },
      { title: "ELENA VOLKOVA 4/4", body: ["Research: thin, 0 sources"], hint: BRIEF_HINT },
    ]);
  });

  test("one source is singular, and a long opener with an ask keeps three opener lines", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      opener: "word ".repeat(60).trim(),
      ask: "ask ".repeat(60).trim(),
      sources: FIXTURE_BRIEF.sources.slice(0, 1),
    };
    expect(lens(stateOn(briefOf(brief, 2))).body).toEqual([
      "OPEN WITH",
      "word word word word word word word word word word word",
      "word word word word word word word word word word word",
      "word word word word word word word word word word...",
      "ASK",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask ask",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask...",
    ]);
    expect(lens(stateOn(briefOf(brief, 3))).body?.at(-1)).toBe("Research: rich, 1 source");
  });

  test("a hook too long for two lines is cut before its source, not after", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      goal: "",
      hooks: [
        {
          text: "Opened the Ignite keynote on building a frontier ecosystem, turning AI into real-world impact for every developer",
          source: "LinkedIn, Nov 18",
        },
      ],
      history: [],
    };
    expect(lens(stateOn(briefOf(brief, 0))).body).toEqual([
      "Runs ecosystem and Demo Day selection at TonX, the TON",
      "accelerator",
      "- Opened the Ignite keynote on building a frontier",
      "  ecosystem, turning AI into... (LinkedIn, Nov 18)",
    ]);
  });

  test("two long angle lines share the page instead of stopping at two lines each", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      angle: [
        "You build computer use, search, and evaluation systems at TurboML, and he is building a stack for the agentic era.",
        "Your harness engineering for agents fits his Build pitch for developers.",
      ],
    };
    expect(lens(stateOn(briefOf(brief, 1))).body).toEqual([
      "YOUR ANGLE",
      "- You build computer use, search, and evaluation systems",
      "  at TurboML, and he is building a stack for the agentic",
      "  era.",
      "- Your harness engineering for agents fits his Build",
      "  pitch for developers.",
    ]);
  });

  test("two 95-character angle lines are both shown whole", () => {
    const angle = [
      "You build agent replay at TurboML, and he says agents need observability to be trusted at work.",
      "Three TurboML teams run your replay tool in CI, the developer adoption his Build keynote asked.",
    ];
    expect(angle.map((line) => line.length)).toEqual([95, 95]);
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, angle }, 1))).body).toEqual([
      "YOUR ANGLE",
      "- You build agent replay at TurboML, and he says agents",
      "  need observability to be trusted at work.",
      "- Three TurboML teams run your replay tool in CI, the",
      "  developer adoption his Build keynote asked.",
    ]);
  });

  test("angle lines that need more than the page keep the earlier ones whole and cut only the last", () => {
    const angle = [
      "You build computer use, search, and evaluation systems at TurboML, and he is building a stack for the agentic era.",
      "You build agent replay at TurboML, and he says agents need observability to be trusted at work.",
      "You shipped smolGPT, a small open model, and he said small models run most agent work.",
    ];
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, angle }, 1))).body).toEqual([
      "YOUR ANGLE",
      "- You build computer use, search, and evaluation systems",
      "  at TurboML, and he is building a stack for the agentic",
      "  era.",
      "- You build agent replay at TurboML, and he says agents",
      "  need observability to be trusted at work.",
      "- You shipped smolGPT, a small open model, and he...",
    ]);
  });

  test("a long name is cut so the page marker stays", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, name: "Maximiliana ".repeat(6).trim() },
    };
    expect(lens(stateOn(briefOf(brief, 1))).title).toBe(
      "MAXIMILIANA MAXIMILIANA MAXIMILIANA MAXIMILIANA... 2/4",
    );
  });

  test("maximum-length fields never exceed the body or line budget", () => {
    const long = (word: string) => Array.from({ length: 40 }, () => word).join(" ");
    const huge: Brief = {
      ...FIXTURE_BRIEF,
      person: {
        name: long("Maximiliana"),
        company: long("Conglomerate"),
        role: long("Director"),
        headline: long("headline"),
      },
      goal: long("goal"),
      hooks: Array.from({ length: BRIEF_LIMITS.hooks }, () => ({
        text: long("hook"),
        source: long("source"),
      })),
      history: Array.from({ length: BRIEF_LIMITS.history }, () => long("history")),
      angle: Array.from({ length: BRIEF_LIMITS.angle }, () => "x".repeat(400)),
      opener: long("opener"),
      ask: long("ask"),
      avoid: Array.from({ length: BRIEF_LIMITS.avoid }, () => long("avoid")),
      lessons: Array.from({ length: BRIEF_LIMITS.lessons }, () => long("lesson")),
    };
    for (const page of [0, 1, 2, 3]) {
      const spec = render(stateOn(briefOf(huge, page), { notice: long("notice") }));
      const [title, body, hint] = spec.texts.map((box) => box.content.split("\n"));
      expect(title).toEqual([expect.stringMatching(new RegExp(` ${page + 1}/4$`))]);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBeLessThanOrEqual(BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
      }
    }
    const who = lens(stateOn(briefOf(huge, 0))).body ?? [];
    expect(who.slice(0, 4)).toEqual([
      "headline headline headline headline headline headline",
      "headline headline headline headline headline headline...",
      "Goal: goal goal goal goal goal goal goal goal goal goal",
      "goal goal goal goal goal goal goal goal goal goal...",
    ]);
  });

  test("prepared answers get IF ASKED pages, two to a page, between the say page and the watch page", () => {
    const brief: Brief = { ...TIM_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] };
    expect([3, 4, 5].map((page) => lens(stateOn(briefOf(brief, page))))).toEqual([
      {
        title: "IF ASKED - TIM COOK - APPLE 4/6",
        body: [
          "Q: What retention do you have, not just users?",
          "I have weekly users, not retention yet. Which number",
          "would you want to see?",
          "",
          "Q: Why would TON care about glasses?",
          "My G2 plugin is a wearable app, the surface you called",
          "next for wearables.",
        ],
        hint: BRIEF_HINT,
      },
      {
        title: "IF ASKED - TIM COOK - APPLE 5/6",
        body: [
          "Q: Who else is on the team?",
          "Right now it is me. What would you need to see from a",
          "solo founder?",
          "",
          "Q: Is this a token project?",
          "No. It is an app with 1,200 weekly users, and the",
          "glasses build on it.",
        ],
        hint: BRIEF_HINT,
      },
      {
        title: "TIM COOK - APPLE 6/6",
        body: lens(stateOn(briefOf(FIXTURE_BRIEF, 3))).body,
        hint: BRIEF_HINT,
      },
    ]);
  });

  test.each([
    [0, ["1/4", "2/4", "3/4", "4/4"]],
    [1, ["1/5", "2/5", "3/5", "IF ASKED 4/5", "5/5"]],
    [2, ["1/5", "2/5", "3/5", "IF ASKED 4/5", "5/5"]],
    [3, ["1/6", "2/6", "3/6", "IF ASKED 4/6", "IF ASKED 5/6", "6/6"]],
    [4, ["1/6", "2/6", "3/6", "IF ASKED 4/6", "IF ASKED 5/6", "6/6"]],
  ])("with %i prepared answers the titles are %j", (count, titles) => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, company: "" },
      ifAsked: FIXTURE_IF_ASKED.slice(0, count),
    };
    expect(
      titles.map((_, page) =>
        (lens(stateOn(briefOf(brief, page))).title ?? "")
          .replace("ELENA VOLKOVA ", "")
          .replace("IF ASKED - ", "IF ASKED "),
      ),
    ).toEqual(titles);
  });

  test("an odd prepared answer has the last IF ASKED page to itself", () => {
    const brief: Brief = { ...FIXTURE_BRIEF, ifAsked: FIXTURE_IF_ASKED.slice(0, 3) };
    expect(lens(stateOn(briefOf(brief, 4))).body).toEqual([
      "Q: Who else is on the team?",
      "Right now it is me. What would you need to see from a",
      "solo founder?",
    ]);
  });

  test("a question and an answer at their maximum lengths are shown whole, within the line", () => {
    const question = `Why would a team of three ever beat ${"Microsoft".padEnd(17, "!")}`;
    const answer = `${"word ".repeat(21)}words`;
    expect([question.length, answer.length]).toEqual([
      IF_ASKED_LIMITS.question,
      IF_ASKED_LIMITS.answer,
    ]);
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, name: "Maximiliana ".repeat(6).trim() },
      ifAsked: [
        { question, answer },
        { question, answer },
      ],
    };
    const spec = render(stateOn(briefOf(brief, 3)));
    const [title, body] = spec.texts.map((box) => box.content.split("\n"));
    expect(title).toEqual(["IF ASKED - MAXIMILIANA MAXIMILIANA MAXIMILIANA... 4/5"]);
    expect(body).toEqual([
      `Q: ${question}`,
      "word word word word word word word word word word word",
      "word word word word word word word word word word words",
      "",
      `Q: ${question}`,
      "word word word word word word word word word word word",
      "word word word word word word word word word word words",
    ]);
    for (const line of [...(title ?? []), ...(body ?? [])]) {
      expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    }
    expect(IF_ASKED_LIMITS.lineChars).toBe(LINE_CHARS);
  });

  test("the researching and brief screens use the home page's boxes", () => {
    const layout = (screen: Screen) => {
      const page = render(stateOn(screen));
      return { captureId: page.captureId, boxes: page.texts.map(({ content: _, ...box }) => box) };
    };
    const home = layout({ kind: "home", cursor: 0 });
    expect(layout(researchingOf(SOURCES_STARTED))).toEqual(home);
    expect(layout(briefOf(FIXTURE_BRIEF, 2))).toEqual(home);
  });
});

const TIM_BRIEF: Brief = {
  ...FIXTURE_BRIEF,
  id: "brief-tim-cook",
  person: { ...FIXTURE_BRIEF.person, name: "Tim Cook", company: "Apple" },
};
const [SAY_CUE, ASK_CUE] = FIXTURE_CUES;
const liveOf = (overrides: Partial<LiveScreen> = {}): LiveScreen => ({
  kind: "live",
  briefId: TIM_BRIEF.id,
  brief: TIM_BRIEF,
  phase: "listening",
  view: { kind: "cue" },
  cue: null,
  pendingCue: null,
  cueRequestedAtMs: null,
  heard: null,
  turn: null,
  lastThem: null,
  wearerSpoke: true,
  startedAtMs: NOW_MS,
  endArmedAtMs: null,
  returnTo: briefOf(TIM_BRIEF, 0),
  ...overrides,
});
const THEM_LINE = "So what are you building on the glasses?";
const THEM = { text: THEM_LINE, atMs: NOW_MS } as const;
const LIVE_HINT = "Tap words now  Scroll brief  2xTap end";
const RISK_CUE = {
  id: "cue-risk",
  kind: "say",
  text: "Fair. Nothing is recorded or stored, and I tell people before we start.",
  risk: true,
} as const;
const FACT_CUE = { id: "cue-fact", kind: "fact", text: "Apple ran 40 pilots last year." } as const;
const ASK_LINES = ["Your ask: Can we get a five-minute slot at TonX Demo Day", "in December?"];
const OPENER_LINES = [
  "Open with: Elena, you said wearables are the next app",
  "surface. I built one on G2.",
];
const pending = (text: string, endedAtMs = NOW_MS) => ({ text, endedAtMs, awaiting: true });

describe("live", () => {
  test.each<[string, LiveScreen, string, string[]]>([
    [
      "starting, which holds the opener",
      liveOf({ phase: "starting", wearerSpoke: false }),
      "LISTENING - TIM COOK",
      ["Starting...", "", ...OPENER_LINES],
    ],
    [
      "listening before the wearer has spoken, which holds the opener",
      liveOf({ wearerSpoke: false, lastThem: "Hi, I'm Tim." }),
      "LISTENING - TIM COOK",
      ["Listening...", "", ...OPENER_LINES],
    ],
    [
      "listening before the wearer has spoken, with no opener, which holds the ask",
      liveOf({ wearerSpoke: false, brief: { ...TIM_BRIEF, opener: "" } }),
      "LISTENING - TIM COOK",
      ["Listening...", "", ...ASK_LINES],
    ],
    [
      "listening with nothing heard after the wearer has spoken, which holds the ask",
      liveOf(),
      "LISTENING - TIM COOK",
      ["Listening...", "", ...ASK_LINES],
    ],
    [
      "listening while words arrive",
      liveOf({ heard: { text: "So what are you", atMs: NOW_MS } }),
      "LISTENING - TIM COOK",
      ["Hearing: So what are you", "", ...ASK_LINES],
    ],
    [
      "analyzing a turn that ended, whose words the card shows, so the bar does not",
      liveOf({ heard: THEM, turn: pending(THEM_LINE) }),
      "ANALYZING...",
      ["Listening...", "", "Thinking about:", THEM_LINE],
    ],
    [
      "analyzing a turn while newer words arrive",
      liveOf({ heard: { text: "And who pays", atMs: NOW_MS }, turn: pending(THEM_LINE) }),
      "ANALYZING...",
      ["Hearing: And who pays", "", "Thinking about:", THEM_LINE],
    ],
    [
      "analyzing a tap before anything was said",
      liveOf({ cueRequestedAtMs: NOW_MS }),
      "ANALYZING...",
      ["Listening...", "", "Thinking about:", "Your next line"],
    ],
    [
      "a say cue",
      liveOf({ cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }) }),
      "SAY THIS",
      ["Listening...", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an ask cue whose line is not known",
      liveOf({ cue: shown(ASK_CUE) }),
      "ASK THIS",
      ["Listening...", "", ASK_CUE.text],
    ],
    [
      "a fact cue",
      liveOf({ cue: shown(FACT_CUE) }),
      "USE THIS",
      ["Listening...", "", FACT_CUE.text],
    ],
    [
      "a steer cue",
      liveOf({ cue: shown({ id: "s", kind: "steer", text: "Back to the pilot." }) }),
      "STEER",
      ["Listening...", "", "Back to the pilot."],
    ],
    [
      "an earlier cue while a newer line is heard",
      liveOf({
        cue: shown(ASK_CUE, NOW_MS, { earlier: true, re: THEM_LINE }),
        heard: { text: "And who pays", atMs: NOW_MS },
      }),
      "ASK THIS (earlier)",
      ["Listening...", "", ASK_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "a cue while their next turn is analyzing, which keeps the card and marks the title",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: "And who pays", atMs: NOW_MS },
        turn: pending("And who pays"),
      }),
      "SAY THIS ~",
      ["Listening...", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an earlier cue while their next turn is analyzing",
      liveOf({ cue: shown(ASK_CUE, NOW_MS, { earlier: true }), turn: pending("And who pays") }),
      "ASK THIS (earlier) ~",
      ["Listening...", "", ASK_CUE.text],
    ],
    [
      "a recovery while their next turn is analyzing",
      liveOf({ cue: shown(RISK_CUE), turn: pending("And who pays") }),
      "RECOVER - SAY THIS ~",
      [
        "Listening...",
        "",
        "Fair. Nothing is recorded or stored, and I tell people",
        "before we start.",
      ],
    ],
    [
      "a cue with a newer one waiting behind it",
      liveOf({ cue: shown(SAY_CUE), pendingCue: { cue: ASK_CUE, re: null } }),
      "SAY THIS ~",
      ["Listening...", "", SAY_CUE.text],
    ],
    [
      "a tap over a cue, which analyzes at once",
      liveOf({ cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }), cueRequestedAtMs: NOW_MS }),
      "ANALYZING...",
      ["Listening...", "", "Thinking about:", "Your next line"],
    ],
    [
      "a turn ending over a used cue, which analyzes it",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS - 1000, { usedAtMs: NOW_MS - 500 }),
        heard: { text: "And who pays", atMs: NOW_MS },
        turn: pending(THEM_LINE),
      }),
      "ANALYZING...",
      ["Hearing: And who pays", "", "Thinking about:", THEM_LINE],
    ],
    [
      "a turn ending over a stale cue, which analyzes it",
      liveOf({ cue: shown(SAY_CUE, NOW_MS - 25_001), turn: pending(THEM_LINE) }),
      "ANALYZING...",
      ["Listening...", "", "Thinking about:", THEM_LINE],
    ],
    [
      "a cue the wearer said",
      liveOf({ cue: shown(SAY_CUE, NOW_MS, { usedAtMs: NOW_MS, re: THEM_LINE }) }),
      "GOOD - KEEP GOING",
      ["Listening...", "", "Said. Listen for their answer."],
    ],
    [
      "a recovery",
      liveOf({ cue: shown(RISK_CUE, NOW_MS, { re: "Glasses like these feel creepy." }) }),
      "RECOVER - SAY THIS",
      [
        "Listening...",
        "",
        "Fair. Nothing is recorded or stored, and I tell people",
        "before we start.",
        "",
        "",
        "Re: Glasses like these feel creepy.",
      ],
    ],
    [
      "ending",
      liveOf({ phase: "ending", heard: THEM }),
      "LISTENING - TIM COOK",
      ["Ending...", "", ...ASK_LINES],
    ],
  ])("with a brief, %s", (_, screen, title, body) => {
    expect(lens(stateOn(screen))).toEqual({
      title,
      body,
      hint: screen.phase === "ending" ? "2xTap leave" : LIVE_HINT,
    });
  });

  const bare = (overrides: Partial<LiveScreen>) =>
    liveOf({ brief: null, briefId: null, ...overrides });

  test.each<[string, LiveScreen, string, string[]]>([
    ["starting", bare({ phase: "starting" }), "LISTENING", ["Starting..."]],
    ["listening", bare({}), "LISTENING", ["Listening..."]],
    [
      "analyzing",
      bare({ turn: pending(THEM_LINE) }),
      "ANALYZING...",
      ["Listening...", "", "Thinking about:", THEM_LINE],
    ],
    [
      "a suggestion",
      bare({ cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }) }),
      "SAY THIS",
      ["Listening...", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an earlier suggestion",
      bare({ cue: shown(SAY_CUE, NOW_MS, { earlier: true }) }),
      "SAY THIS (earlier)",
      ["Listening...", "", SAY_CUE.text],
    ],
    [
      "used",
      bare({ cue: shown(SAY_CUE, NOW_MS, { usedAtMs: NOW_MS }) }),
      "GOOD - KEEP GOING",
      ["Listening...", "", "Said. Listen for their answer."],
    ],
    [
      "a recovery",
      bare({ cue: shown(RISK_CUE) }),
      "RECOVER - SAY THIS",
      [
        "Listening...",
        "",
        "Fair. Nothing is recorded or stored, and I tell people",
        "before we start.",
      ],
    ],
  ])("without a brief, %s", (_, screen, title, body) => {
    expect(lens(stateOn(screen))).toEqual({ title, body, hint: LIVE_HINT });
  });

  test.each<[string, LiveScreen, string]>([
    [
      "a suggestion while words arrive, which keeps the card still",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: `${THEM_LINE} And who pays?`, atMs: NOW_MS },
      }),
      "Listening...",
    ],
    [
      "a recovery while words arrive",
      liveOf({ cue: shown(RISK_CUE, NOW_MS, { re: THEM_LINE }), heard: THEM }),
      "Listening...",
    ],
    [
      "an earlier suggestion while their next turn is analyzing",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { earlier: true, re: THEM_LINE }),
        heard: { text: "And who pays?", atMs: NOW_MS },
        turn: pending("And who pays?"),
      }),
      "Listening...",
    ],
    [
      "the wearer saying the cue",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: SAY_CUE.text, atMs: NOW_MS },
      }),
      "Listening...",
    ],
    [
      "a used cue while their answer arrives",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { usedAtMs: NOW_MS }),
        heard: { text: "Nice, and who pays?", atMs: NOW_MS },
      }),
      "Listening...",
    ],
    [
      "a turn being analyzed whose words are heard, in other case and punctuation",
      liveOf({
        heard: { text: "so, what are you building on the glasses", atMs: NOW_MS },
        turn: pending(THEM_LINE),
      }),
      "Listening...",
    ],
    [
      "a turn being analyzed whose words are only the start of the heard words",
      liveOf({
        heard: { text: `${THEM_LINE} And who pays?`, atMs: NOW_MS },
        turn: pending(THEM_LINE),
      }),
      "Hearing: ...you building on the glasses? And who pays?",
    ],
  ])("the bar with %s", (_, screen, bar) => {
    expect(lens(stateOn(screen)).body?.[0]).toBe(bar);
  });

  test("a card being read does not change as their words stream and their turn ends", () => {
    const card = shown(SAY_CUE, NOW_MS, { re: THEM_LINE });
    const frames = [
      liveOf({ cue: card }),
      liveOf({ cue: card, heard: { text: "And who", atMs: NOW_MS + 200 } }),
      liveOf({ cue: card, heard: { text: "And who pays for", atMs: NOW_MS + 400 } }),
      liveOf({
        cue: card,
        heard: { text: "And who pays for it?", atMs: NOW_MS + 600 },
        turn: pending("And who pays for it?", NOW_MS + 600),
      }),
    ].map((screen) => lens(stateOn(screen, { nowMs: NOW_MS + 700 })));
    for (const frame of frames) expect(frame.body).toEqual(frames[0]?.body);
    expect(frames.map((frame) => frame.title)).toEqual([
      "SAY THIS",
      "SAY THIS",
      "SAY THIS",
      "SAY THIS ~",
    ]);
  });

  test("a brief with no ask leaves the card empty while listening", () => {
    expect(lens(stateOn(liveOf({ brief: { ...TIM_BRIEF, ask: "" } }))).body).toEqual([
      "Listening...",
    ]);
  });

  test.each([
    ["3999 ms", 3999, ["Hearing: So what are you", "", ...ASK_LINES]],
    ["4000 ms", 4000, ["Listening...", "", ...ASK_LINES]],
  ])("words last heard %s ago", (_, ageMs, body) => {
    const screen = liveOf({ heard: { text: "So what are you", atMs: NOW_MS } });
    expect(lens(stateOn(screen, { nowMs: NOW_MS + ageMs })).body).toEqual(body);
  });

  test("the bar keeps the newest words and cuts the oldest on a word boundary", () => {
    const text = "So what are you building on the glasses, and who is it really for in the end?";
    expect(lens(stateOn(liveOf({ heard: { text, atMs: NOW_MS } }))).body?.[0]).toBe(
      "Hearing: ...and who is it really for in the end?",
    );
  });

  test("the title no longer counts minutes", () => {
    expect(lens(stateOn(liveOf(), { nowMs: NOW_MS + 12 * 60_000 })).title).toBe(
      "LISTENING - TIM COOK",
    );
  });

  test("a brief page shows the same body the brief screen shows, under the minutes", () => {
    const screen = liveOf({ cue: shown(SAY_CUE), view: { kind: "brief", page: 1 } });
    expect(lens(stateOn(screen, { nowMs: NOW_MS + 61_000 }))).toEqual({
      title: "LIVE - TIM COOK 1m",
      body: [
        "YOUR ANGLE",
        "- You shipped a mobile app with 1,200 weekly users, the",
        "  kind of traction she asks for",
        "- Your G2 plugin is a wearable app, the surface she",
        "  called next",
      ],
      hint: "Scroll up for cue  2xTap end",
    });
    for (const page of [0, 1, 2, 3]) {
      expect(lens(stateOn(liveOf({ view: { kind: "brief", page } }))).body).toEqual(
        lens(stateOn(briefOf(TIM_BRIEF, page))).body,
      );
    }
  });

  test("the brief view shows the IF ASKED pages the brief screen shows", () => {
    const brief: Brief = { ...TIM_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] };
    for (const page of [0, 1, 2, 3, 4, 5]) {
      expect(lens(stateOn(liveOf({ brief, view: { kind: "brief", page } }))).body).toEqual(
        lens(stateOn(briefOf(brief, page))).body,
      );
    }
    expect(lens(stateOn(liveOf({ brief, view: { kind: "brief", page: 4 } }))).body?.[0]).toBe(
      "Q: Who else is on the team?",
    );
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(liveOf(), { notice: "2xTap again to end" })).hint).toBe(
      "2xTap again to end",
    );
  });

  test("maximum-length cue, heard, ask, and name text stay inside the body and the line", () => {
    // Short words between full-width ones force the most lines 140 characters can take.
    const text = `a ${"b".repeat(56)} c ${"d".repeat(56)} ${"e".repeat(22)}`;
    expect(text.length).toBe(CUE_MAX_CHARS);
    const longest = { id: "cue-9", kind: "steer", text, risk: true } as const;
    const words = "word ".repeat(80).trim();
    const brief = {
      ...TIM_BRIEF,
      person: { ...TIM_BRIEF.person, name: "Maximiliana ".repeat(6).trim() },
      ask: words,
    };
    const heard = { text: `${words} ${"x".repeat(80)}`, atMs: NOW_MS };
    const screens = [
      liveOf({ brief, heard, cue: shown(longest, NOW_MS, { re: words }) }),
      liveOf({ brief, heard, cue: shown({ ...longest, risk: false }, NOW_MS, { earlier: true }) }),
      liveOf({ brief, heard }),
      liveOf({ brief, heard, turn: pending(words) }),
      liveOf({ brief, heard, cue: shown(longest, NOW_MS, { usedAtMs: NOW_MS }) }),
    ];
    const bodies = screens.map((screen) => {
      const page = render(stateOn(screen, { notice: "notice ".repeat(20) }));
      const [title, body, hint] = page.texts.map((box) => box.content.split("\n"));
      expect(title?.length).toBe(1);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBeLessThanOrEqual(BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
      }
      return body;
    });
    expect(bodies[0]).toEqual([
      "Listening...",
      "",
      "a",
      "b".repeat(56),
      "c",
      `${"d".repeat(53)}...`,
      "Re: word word word word word word word word word word...",
    ]);
    expect(bodies[2]).toEqual([
      `Hearing: ...${"x".repeat(44)}`,
      "",
      "Your ask: word word word word word word word word word",
      "word word word word word word word word word word word",
      "word word word word word word word word word word...",
    ]);
    expect(bodies[3]).toEqual([
      `Hearing: ...${"x".repeat(44)}`,
      "",
      "Thinking about:",
      "word word word word word word word word word word word",
      "word word word word word word word word word word...",
    ]);
    expect(lens(stateOn(screens[2] ?? liveOf())).title).toBe(
      "LISTENING - MAXIMILIANA MAXIMILIANA MAXIMILIANA...",
    );
  });

  test("relay text with curly quotes, dashes, and emoji reaches the lens as ASCII", () => {
    const cue = {
      id: "cue-9",
      kind: "say",
      text: "Say \u201cwe\u2019re live\u201d \u2014 then pause\u2026 \u{1F680}",
    } as const;
    const heard = { text: "Caf\u00e9\u00a0demo?", atMs: NOW_MS } as const;
    expect(
      lens(
        stateOn(liveOf({ cue: shown(cue, NOW_MS, { re: "Caf\u00e9?" }), heard }), {
          notice: "Saved \u2013 done",
        }),
      ),
    ).toEqual({
      title: "SAY THIS",
      body: ["Listening...", "", 'Say "we\'re live" - then pause...', "", "", "", "Re: Cafe?"],
      hint: "Saved - done",
    });
    expect(lens(stateOn(liveOf({ heard }))).body?.[0]).toBe("Hearing: Cafe demo?");
  });
});

const wrapping: Screen = { kind: "wrapping", sinceMs: NOW_MS, returnTo: briefOf(TIM_BRIEF, 0) };
const debriefOf = (debrief: Debrief, page = 0): DebriefScreen => ({
  kind: "debrief",
  debrief,
  plan: {
    id: "plan-2",
    kind: "DEBRIEF",
    title: "Debrief with Tim Cook",
    items: [
      { id: "lessons", enabled: true, action: { kind: "NOTION_ADD_LESSONS", lessons: ["x"] } },
    ],
  },
  page,
  discardArmedAtMs: null,
});
const DEBRIEF_HINT = "Tap save  Scroll more  2xTap discard";

describe("wrapping up", () => {
  test("says the debrief is being written", () => {
    expect(lens(stateOn(wrapping))).toEqual({
      title: "WRAPPING UP",
      body: ["Writing your debrief..."],
      hint: "2xTap skip",
    });
  });
});

describe("debrief", () => {
  test.each([
    [
      0,
      "DEBRIEF - PROGRESS 1/4",
      [
        "Elena liked the G2 demo and wants traction numbers",
        "before offering a Demo Day slot.",
        "",
        "Next: Email Elena the traction numbers by Friday.",
      ],
    ],
    [
      1,
      "DEBRIEF - PROGRESS 2/4",
      [
        "WENT WELL",
        "+ Opened with her own quote about wearables",
        "+ Showed the demo on the glasses",
        "DO DIFFERENTLY",
        "- Had no weekly retention number ready",
        "- Made the ask before she asked about users",
      ],
    ],
    [
      2,
      "DEBRIEF - PROGRESS 3/4",
      [
        "PROMISED",
        "Me: Send weekly users and retention by Friday",
        "Them: Share the Demo Day application form",
      ],
    ],
    [
      3,
      "DEBRIEF - PROGRESS 4/4",
      [
        "FOR YOUR PLAYBOOK",
        "- Bring retention numbers, not only user counts, to",
        "  accelerator leads.",
        "- Wait for the first question about users before making",
        "  the ask.",
      ],
    ],
  ])("page %i of the fixture debrief", (page, title, body) => {
    expect(lens(stateOn(debriefOf(FIXTURE_DEBRIEF, page)))).toEqual({
      title,
      body,
      hint: DEBRIEF_HINT,
    });
  });

  test("page 1 shows the longest recap and next step whole, with no cut", () => {
    const debrief: Debrief = {
      ...FIXTURE_DEBRIEF,
      recap:
        "Om pitched an agent replay tool; Satya questioned the three-team sample and suggested leading with failure data from outside teams, then offered an intro to Priya Raman on Copilot extensibility.",
      nextStep:
        "Send Satya a one-page summary with the replay demo and failure data from outside teams by Friday, then follow up with Priya Raman next week.",
    };
    expect(debrief.recap.length).toBe(194);
    expect(debrief.nextStep.length).toBe(140);
    expect(lens(stateOn(debriefOf(debrief, 0))).body).toEqual([
      "Om pitched an agent replay tool; Satya questioned the",
      "three-team sample and suggested leading with failure",
      "data from outside teams, then offered an intro to Priya",
      "Raman on Copilot extensibility.",
      "Next: Send Satya a one-page summary with the replay demo",
      "and failure data from outside teams by Friday, then",
      "follow up with Priya Raman next week.",
    ]);
  });

  test("a debrief with only a recap has one page and no page marker", () => {
    const bare: Debrief = {
      ...FIXTURE_DEBRIEF,
      outcome: "unclear",
      recap: "Too noisy to tell.",
      wentWell: [],
      improve: [],
      commitments: [],
      nextStep: "",
      lessons: [],
    };
    expect(lens(stateOn(debriefOf(bare)))).toEqual({
      title: "DEBRIEF - UNCLEAR",
      body: ["Too noisy to tell."],
      hint: DEBRIEF_HINT,
    });
  });

  test("empty pages are left out, so the playbook can be page 2 of 2", () => {
    const debrief: Debrief = {
      ...FIXTURE_DEBRIEF,
      outcome: "achieved",
      wentWell: [],
      improve: [],
      commitments: [],
    };
    expect(lens(stateOn(debriefOf(debrief, 1))).title).toBe("DEBRIEF - ACHIEVED 2/2");
    expect(lens(stateOn(debriefOf(debrief, 1))).body?.[0]).toBe("FOR YOUR PLAYBOOK");
  });

  test("one went-well line alone is enough for the second page, with no empty heading", () => {
    const debrief: Debrief = { ...FIXTURE_DEBRIEF, commitments: [], lessons: [], improve: [] };
    expect(lens(stateOn(debriefOf(debrief, 1)))).toEqual({
      title: "DEBRIEF - PROGRESS 2/2",
      body: [
        "WENT WELL",
        "+ Opened with her own quote about wearables",
        "+ Showed the demo on the glasses",
      ],
      hint: DEBRIEF_HINT,
    });
  });

  test("maximum-length fields stay inside the body and the line on every page", () => {
    const long = (word: string) => Array.from({ length: 40 }, () => word).join(" ");
    const huge: Debrief = {
      ...FIXTURE_DEBRIEF,
      recap: long("recap"),
      wentWell: Array.from({ length: DEBRIEF_LIMITS.wentWell }, () => long("well")),
      improve: Array.from({ length: DEBRIEF_LIMITS.improve }, () => long("better")),
      commitments: Array.from({ length: DEBRIEF_LIMITS.commitments }, (_, i) => ({
        owner: i % 2 === 0 ? ("me" as const) : ("them" as const),
        text: long("promise"),
      })),
      nextStep: long("next"),
      lessons: Array.from({ length: DEBRIEF_LIMITS.lessons }, () => long("lesson")),
    };
    for (const page of [0, 1, 2, 3]) {
      const spec = render(stateOn(debriefOf(huge, page), { notice: long("notice") }));
      const [title, body, hint] = spec.texts.map((box) => box.content.split("\n"));
      expect(title).toEqual([`DEBRIEF - PROGRESS ${page + 1}/4`]);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBe(BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
      }
    }
    expect(lens(stateOn(debriefOf(huge, 0))).body).toEqual([
      "recap recap recap recap recap recap recap recap recap",
      "recap recap recap recap recap recap recap recap recap",
      "recap recap recap recap recap recap recap recap recap",
      "recap recap recap recap recap recap recap recap recap...",
      "Next: next next next next next next next next next next",
      "next next next next next next next next next next next",
      "next next next next next next next next next next...",
    ]);
    expect(lens(stateOn(debriefOf(huge, 1))).body).toEqual([
      "WENT WELL",
      "+ well well well well well well well well well well well",
      "  well well well well well well well well well well well",
      "  well well well well well well well well well well...",
      "DO DIFFERENTLY",
      "- better better better better better better better",
      "  better better better better better better better...",
    ]);
  });
});

const previewOf = (plan: ActionPlan, cursor = 0): PreviewScreen => ({
  kind: "preview",
  plan,
  cursor,
  holdStartedAtMs: null,
  returnTo: { kind: "home", cursor: 0 },
});

const countdownOf = (plan: ActionPlan, remainingMs: number): CountdownScreen => ({
  kind: "countdown",
  plan,
  endsAtMs: NOW_MS + remainingMs,
  returnTo: { kind: "home", cursor: 0 },
});

const DEBRIEF: ActionPlan = {
  id: "plan-3",
  kind: "DEBRIEF",
  title: "Debrief with Elena",
  items: [
    {
      id: "conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Elena Volkova, Demo Day slot" },
    },
    {
      id: "person",
      enabled: true,
      action: { kind: "NOTION_UPDATE_PERSON", name: "Elena Volkova" },
    },
    {
      id: "lessons",
      enabled: true,
      action: {
        kind: "NOTION_ADD_LESSONS",
        lessons: ["Bring retention numbers.", "Wait for the first question about users."],
      },
    },
  ],
};

describe("preview", () => {
  test("a plan shows Send and both items", () => {
    expect(lens(stateOn(previewOf(SAVE_PLAN)))).toEqual({
      title: "DEBRIEF - SAVE?",
      body: [
        "> Send (5s undo)",
        "  [x] Notion: save conversation",
        "  [x] Notion: update Elena Volkova",
      ],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("an unchecked item shows an empty box", () => {
    expect(lens(stateOn(previewOf(togglePlanItem(SAVE_PLAN, "conversation"), 1))).body).toEqual([
      "  Send (5s undo)",
      "> [ ] Notion: save conversation",
      "  [x] Notion: update Elena Volkova",
    ]);
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(previewOf(SAVE_PLAN), { notice: "Cancelled" })).hint).toBe("Cancelled");
  });

  test("a debrief plan labels every coach action", () => {
    expect(lens(stateOn(previewOf(DEBRIEF)))).toEqual({
      title: "DEBRIEF - SAVE?",
      body: [
        "> Send (5s undo)",
        "  [x] Notion: save conversation",
        "  [x] Notion: update Elena Volkova",
        "  [x] Playbook: 2 lessons",
      ],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("one lesson is singular", () => {
    const plan: ActionPlan = {
      ...DEBRIEF,
      items: [
        {
          id: "lessons",
          enabled: true,
          action: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
        },
      ],
    };
    expect(lens(stateOn(previewOf(plan))).body).toEqual([
      "> Send (5s undo)",
      "  [x] Playbook: 1 lesson",
    ]);
  });
});

describe("countdown", () => {
  const ACTIONS = ["-> Notion: save conversation", "-> Notion: update Elena Volkova"];

  test.each([
    [5000, "SENDING IN 5s", "[##########]"],
    [4001, "SENDING IN 5s", "[#########-]"],
    [4000, "SENDING IN 4s", "[########--]"],
    [1, "SENDING IN 1s", "[#---------]"],
    [0, "SENDING IN 1s", "[----------]"],
  ])("%i ms left reads %s with %s", (remainingMs, title, bar) => {
    expect(lens(stateOn(countdownOf(SAVE_PLAN, remainingMs)))).toEqual({
      title,
      body: [bar, ...ACTIONS],
      hint: "ANY INPUT = CANCEL",
    });
  });

  test("lists only the enabled items", () => {
    expect(lens(stateOn(countdownOf(togglePlanItem(DEBRIEF, "person"), 2500))).body).toEqual([
      "[#####-----]",
      "-> Notion: save conversation",
      "-> Playbook: 2 lessons",
    ]);
  });
});

const EVERY_SCREEN: Screen[] = [
  { kind: "home", cursor: 0 },
  { kind: "recent", cursor: 1 },
  { kind: "listening", phase: "recording", transcript: "", returnTo: { kind: "home", cursor: 0 } },
  {
    kind: "listening",
    phase: "thinking",
    transcript: "Elena from TonX",
    returnTo: { kind: "home", cursor: 0 },
  },
  previewOf(SAVE_PLAN),
  previewOf(DEBRIEF, 3),
  countdownOf(SAVE_PLAN, 5000),
  countdownOf(SAVE_PLAN, 0),
  researchingOf(SOURCES_STARTED),
  briefOf(FIXTURE_BRIEF, 0),
  briefOf(FIXTURE_BRIEF, 3),
  liveOf({ phase: "starting" }),
  liveOf({ heard: THEM }),
  liveOf({ heard: THEM, turn: pending(THEM_LINE) }),
  liveOf({ cue: shown(ASK_CUE, NOW_MS, { re: THEM_LINE }), heard: THEM }),
  liveOf({ cue: shown(ASK_CUE, NOW_MS, { earlier: true }) }),
  liveOf({ cue: shown(ASK_CUE, NOW_MS, { usedAtMs: NOW_MS }) }),
  liveOf({ cue: shown(RISK_CUE) }),
  liveOf({ brief: null, briefId: null }),
  liveOf({ view: { kind: "brief", page: 2 } }),
  liveOf({ phase: "ending" }),
  wrapping,
  debriefOf(FIXTURE_DEBRIEF, 0),
  debriefOf(FIXTURE_DEBRIEF, 2),
];

test("every screen uses the same boxes, so any change between screens is a text upgrade", () => {
  const pages = EVERY_SCREEN.map((screen) => render(stateOn(screen)));
  const layouts = pages.map((page) =>
    page.texts.map(({ content: _, ...layout }) => ({ ...layout, captureId: page.captureId })),
  );
  for (const layout of layouts) expect(layout).toEqual(layouts[0]);
  for (const a of pages) {
    for (const b of pages) {
      if (a !== b) expect(diffPage(a, b).kind).toBe("upgrade");
    }
  }
});

test("very long names, plans, and transcripts never exceed the line budget", () => {
  const long = (word: string) => Array.from({ length: 30 }, () => word).join(" ");
  const nextUp = RADAR.nextUp;
  if (nextUp === null) throw new Error("the fixture radar has a next meeting");
  const radar = {
    ...RADAR,
    recent: RECENT.map((talk) => ({ ...talk, personName: long("Bartholomew") })),
    nextUp: {
      startsAtIso: nextUp.startsAtIso,
      dossier: {
        ...nextUp.dossier,
        name: long("Maximiliana"),
        company: long("Conglomerate"),
        lastTouchpoint: long("touchpoint"),
      },
    },
  };
  const longPlan: ActionPlan = {
    ...SAVE_PLAN,
    items: Array.from({ length: 9 }, (_, i) => ({
      id: `item-${i}`,
      enabled: true,
      action: { kind: "NOTION_UPDATE_PERSON" as const, name: long("words") },
    })),
  };
  const screens: Screen[] = [
    previewOf(longPlan, 8),
    previewOf({ ...longPlan, items: longPlan.items.slice(0, 2) }),
    countdownOf(longPlan, 3000),
    { kind: "home", cursor: 1 },
    { kind: "home", cursor: 4 },
    { kind: "recent", cursor: 2 },
    {
      kind: "listening",
      phase: "thinking",
      transcript: long("transcript"),
      returnTo: { kind: "home", cursor: 0 },
    },
  ];
  for (const screen of screens) {
    const page = render(stateOn(screen, { radar, notice: long("notice") }));
    const [title, body, hint] = page.texts.map((box) => box.content.split("\n"));
    expect(title?.length).toBe(1);
    expect(hint?.length).toBe(1);
    expect(body?.length).toBeLessThanOrEqual(BODY_LINES);
    for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
      expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    }
  }
});

describe("link status", () => {
  const homeScreen = { kind: "home", cursor: 0 } as const;

  test("unpaired shows the pairing prompt with an empty hint", () => {
    expect(lens(stateOn(homeScreen, { link: "unpaired" }))).toEqual({
      title: "BACKCHANNEL",
      body: ["Not paired.", "Open Backchannel on your phone", "and enter your pairing code."],
      hint: "",
    });
  });

  test("unpaired hides any screen and any notice", () => {
    const brief: Screen = { kind: "brief", brief: FIXTURE_BRIEF, page: 1, returnTo: homeScreen };
    expect(lens(stateOn(brief, { link: "unpaired", notice: "Cancelled" }))).toEqual({
      title: "BACKCHANNEL",
      body: ["Not paired.", "Open Backchannel on your phone", "and enter your pairing code."],
      hint: "",
    });
  });

  test.each(["offline", "connecting"] as const)(
    "%s keeps the last home page and says it is reconnecting",
    (link) => {
      expect(lens(stateOn(homeScreen, { link }))).toEqual({
        title: "BACKCHANNEL",
        body: ["NEXT (8m): ALEX CHEN - SEQUOIA", "> Brief Alex", "  Speak", "  Coach me now"],
        hint: "Offline. Reconnecting...",
      });
    },
  );

  test("offline on a brief replaces its hint too", () => {
    const brief: Screen = { kind: "brief", brief: FIXTURE_BRIEF, page: 1, returnTo: homeScreen };
    expect(lens(stateOn(brief, { link: "offline" })).hint).toBe("Offline. Reconnecting...");
  });

  test("a notice wins over the offline hint", () => {
    expect(lens(stateOn(homeScreen, { link: "offline", notice: "Offline" })).hint).toBe("Offline");
  });

  test.each(["online", "fixture"] as const)("%s shows the usual hint", (link) => {
    expect(lens(stateOn(homeScreen, { link })).hint).toBe(HOME_HINT);
  });

  test("the unpaired and offline pages use the home page's boxes", () => {
    const layout = (state: AppState) => {
      const page = render(state);
      return {
        captureId: page.captureId,
        boxes: page.texts.map(({ content: _, ...box }) => box),
      };
    };
    const home = stateOn(homeScreen);
    expect(layout(stateOn(homeScreen, { link: "unpaired" }))).toEqual(layout(home));
    expect(layout(stateOn(homeScreen, { link: "offline" }))).toEqual(layout(home));
    expect(diffPage(render(home), render(stateOn(homeScreen, { link: "unpaired" }))).kind).toBe(
      "upgrade",
    );
  });
});
