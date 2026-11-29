import {
  type ActionPlan,
  BRIEF_LIMITS,
  BRIEF_SLOTS,
  type Brief,
  CUE_MAX_CHARS,
  DEBRIEF_LIMITS,
  type Debrief,
  DISPLAY,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fitsSlot,
  IF_ASKED_LIMITS,
  LENS_BODY_LINES,
  LENS_LINE_CHARS,
  type LensSlot,
  lensWidth,
  lensWrap,
  type ResearchStep,
  type StagedBrief,
  togglePlanItem,
} from "@wingman/shared";
import { describe, expect, test } from "vitest";
import { diffPage } from "../display/page-spec";
import { FIXTURE_IF_ASKED } from "../relay/fixture-link";
import { render } from "./render";
import type {
  AppState,
  BriefPage,
  BriefScreen,
  CountdownScreen,
  DebriefScreen,
  LiveScreen,
  PreviewScreen,
  ResearchEntry,
  ResearchingScreen,
  Screen,
} from "./state";
import { briefPages, homeItemKey, homeItems, relativeDay } from "./state";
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

// The words in each box, without the spaces that centre a title or a hint.
function lens(state: AppState) {
  const [title, body, hint] = render(state).texts.map((box) => box.content);
  return { title: title?.trimStart(), body: body?.split("\n"), hint: hint?.trimStart() };
}

const REST = { kind: "home", cursor: null } as const;
const homeOn = (cursor: string): Screen => ({ kind: "home", cursor });
const HOME_HINT = "Hold speak  Tap live  2xTap exit";
const WAITING_HINT = "Hold speak  Tap live  Scroll choose";
const CHOSEN_HINT = "Tap open  Scroll up to return  2xTap exit";

const stagedOf = (names: readonly string[]): StagedBrief[] =>
  names.map((name, index) => ({
    briefId: `brief-${index}`,
    name,
    company: "Apple",
    headline: "CEO at Apple",
    goal: "",
    createdAt: "2026-11-25T09:58:00.000Z",
  }));
const TWO_READY = stagedOf(["Tim Cook", "Jony Ive"]);

describe("home", () => {
  test("with nothing waiting the lens rests: no body, and a hint for the two actions and the exit", () => {
    expect(lens(stateOn(REST, { radar: NO_MEETING }))).toEqual({
      title: "Wingman",
      body: [""],
      hint: HOME_HINT,
    });
  });

  test("a meeting and two ready briefs are plain lines, and the hint offers the scroll to them", () => {
    expect(lens(stateOn(REST, { radar: { ...RADAR, staged: TWO_READY } }))).toEqual({
      title: "Wingman",
      body: ["Next (8m): Alex Chen - Sequoia", "Ready: Tim Cook", "Ready: Jony Ive", "Brief Alex"],
      hint: WAITING_HINT,
    });
  });

  test("an unsaved debrief and recent talks wait under no meeting line", () => {
    const { debrief, plan } = debriefOf(FIXTURE_DEBRIEF);
    expect(lens(stateOn(REST, { radar: RECENT_ONLY, unsaved: { debrief, plan } }))).toEqual({
      title: "Wingman",
      body: ["Unsaved debrief", "Recent talks (3)"],
      hint: WAITING_HINT,
    });
  });

  test("recent talks are counted on one line, with no line for the last one", () => {
    expect(lens(stateOn(REST, { radar: WITH_RECENT })).body).toEqual([
      "Next (8m): Alex Chen - Sequoia",
      "Brief Alex",
      "Recent talks (3)",
    ]);
  });

  test("the cursor marks the line scrolled to, and the hint says what a tap opens and the way back", () => {
    const radar = { ...RADAR, staged: TWO_READY };
    expect(lens(stateOn(homeOn("staged:brief-1"), { radar }))).toEqual({
      title: "Wingman",
      body: [
        "Next (8m): Alex Chen - Sequoia",
        "  Ready: Tim Cook",
        "> Ready: Jony Ive",
        "  Brief Alex",
      ],
      hint: CHOSEN_HINT,
    });
    expect(lens(stateOn(homeOn("brief:alex-chen"), { radar })).body?.at(-1)).toBe("> Brief Alex");
  });

  test("a cursor whose item is gone draws the lens at rest", () => {
    const radar = { ...RADAR, staged: TWO_READY };
    expect(lens(stateOn(homeOn("staged:brief-9"), { radar }))).toEqual(
      lens(stateOn(REST, { radar })),
    );
  });

  test("minutes round to the nearest minute and read now once the meeting starts", () => {
    const at = (offsetMs: number) => lens(stateOn(REST, { nowMs: NOW_MS + offsetMs })).body?.[0];
    expect(at(-20_000)).toBe("Next (8m): Alex Chen - Sequoia");
    expect(at(5 * 60_000)).toBe("Next (3m): Alex Chen - Sequoia");
    expect(at(8 * 60_000)).toBe("Next (now): Alex Chen - Sequoia");
    expect(at(9 * 60_000)).toBe("Next (now): Alex Chen - Sequoia");
  });

  test("with everything waiting and five staged briefs, the two newest show and the body still fits", () => {
    const { debrief, plan } = debriefOf(FIXTURE_DEBRIEF);
    const staged = stagedOf(["Tim Cook", "Maximiliana Konstantinopoulou-Abernathy", "C", "D", "E"]);
    const { body } = lens(
      stateOn(REST, { radar: { ...WITH_RECENT, staged }, unsaved: { debrief, plan } }),
    );
    expect(body).toEqual([
      "Next (8m): Alex Chen - Sequoia",
      "Ready: Tim Cook",
      "Ready: Maximiliana Konstantinopoulou-Abernathy",
      "Brief Alex",
      "Unsaved debrief",
      "Recent talks (3)",
    ]);
    expect(body?.length).toBeLessThanOrEqual(LENS_BODY_LINES);
    expect(body?.every((line) => line.length <= LENS_LINE_CHARS)).toBe(true);
  });

  test("a staged name too long for the line is cut with an ellipsis", () => {
    const staged = stagedOf(["Bartholomew Alexander Fitzgerald-Montgomery Worthington III"]);
    const radar = { ...NO_MEETING, staged };
    expect(lens(stateOn(REST, { radar })).body).toEqual([
      "Ready: Bartholomew Alexander Fitzgerald-Montgomery...",
    ]);
    const chosen = lens(stateOn(homeOn("staged:brief-0"), { radar })).body;
    expect(chosen).toEqual(["> Ready: Bartholomew Alexander Fitzgerald-Montgomery..."]);
    expect(chosen?.every((line) => line.length <= LENS_LINE_CHARS)).toBe(true);
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(REST, { notice: "Relay down" })).hint).toBe("Relay down");
  });

  // Every home there is: each mix of what can wait, at rest and with the cursor on each line.
  const homeStates = (): AppState[] =>
    [NO_MEETING, RADAR, RECENT_ONLY, WITH_RECENT]
      .flatMap((radar) => [radar, { ...radar, staged: TWO_READY }])
      .flatMap((radar) => {
        const { debrief, plan } = debriefOf(FIXTURE_DEBRIEF);
        return [null, { debrief, plan }].map((unsaved) => ({ radar, unsaved }));
      })
      .flatMap((listed) =>
        [null, ...homeItems(listed).map(homeItemKey)].map((cursor) =>
          stateOn({ kind: "home", cursor }, listed),
        ),
      );
  const atRest = (state: AppState) => state.screen.kind === "home" && state.screen.cursor === null;

  test("the hint names at most three gestures in every home state, in the words used elsewhere", () => {
    expect(homeStates().length).toBe(56);
    for (const state of homeStates()) {
      const gestures = lens(state).hint?.split("  ") ?? [];
      expect(gestures.length).toBeLessThanOrEqual(3);
      for (const gesture of gestures) expect(gesture).toMatch(/^(Hold|Tap|Scroll|2xTap) [a-z]/);
      expect(gestures.slice(0, 2)).toEqual(
        atRest(state) ? ["Hold speak", "Tap live"] : ["Tap open", "Scroll up to return"],
      );
    }
  });

  test("double tap to exit is named whenever there is nothing to scroll to or the cursor is out", () => {
    for (const state of homeStates()) {
      const scrollTakesItsPlace = atRest(state) && homeItems(state).length > 0;
      expect(lens(state).hint?.endsWith("2xTap exit")).toBe(!scrollTakesItsPlace);
    }
  });

  test("at rest no line carries a cursor or its indent, and one line does once it is scrolled to", () => {
    for (const state of homeStates()) {
      const body = lens(state).body ?? [];
      expect(body.filter((line) => line.startsWith("> ")).length).toBe(atRest(state) ? 0 : 1);
      if (atRest(state)) expect(body.filter((line) => line.startsWith(" "))).toEqual([]);
    }
  });

  test("no home state offers Speak or Coach me now, or asks who the wearer is about to meet", () => {
    for (const state of homeStates()) {
      const { body = [], hint = "" } = lens(state);
      expect([...body, hint].join("\n")).not.toMatch(/Speak|Coach me now|Say who|Last:/);
    }
  });
});

describe("recent talks", () => {
  test("lists each talk with its outcome and relative day, cursor on the second", () => {
    expect(lens(stateOn({ kind: "recent", cursor: 1 }, { radar: WITH_RECENT }))).toEqual({
      title: "Recent talks (3)",
      body: ["  Elena - Progress  today", "> Tim - Got it  yesterday", "  Satya - Missed  Nov 20"],
      hint: "Scroll talks  2xTap back",
    });
  });

  test("an empty list says so", () => {
    expect(lens(stateOn({ kind: "recent", cursor: 0 })).body).toEqual(["No talks yet"]);
  });

  test.each([
    ["achieved", "Got it"],
    ["progress", "Progress"],
    ["missed", "Missed"],
    ["unclear", "Unclear"],
  ] as const)("a talk that ended %s is labelled %s", (outcome, label) => {
    const [latest] = RECENT;
    if (latest === undefined) throw new Error("no recent talk");
    const radar = { ...RADAR, recent: [{ ...latest, outcome }] };
    expect(lens(stateOn({ kind: "recent", cursor: 0 }, { radar })).body).toEqual([
      `> Elena - ${label}  today`,
    ]);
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
  const from = REST;

  test("recording with no transcript asks for speech", () => {
    expect(
      lens(stateOn({ kind: "listening", phase: "recording", transcript: "", returnTo: from })),
    ).toEqual({ title: "Listening", body: ["Speak now"], hint: "Tap stop  2xTap cancel" });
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
    ).toEqual({ title: "Thinking", body: ["Elena from TonX"], hint: "2xTap cancel" });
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
  returnTo: REST,
});

const started = (step: ResearchStep): ResearchEntry => ({ step, status: "started", detail: "" });

const SOURCES_STARTED = (["profile", "playbook", "people", "posts", "web", "x"] as const).map(
  started,
);

describe("researching", () => {
  test("every source started shows an ellipsis for each", () => {
    expect(lens(stateOn(researchingOf(SOURCES_STARTED)))).toEqual({
      title: "Researching",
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
      title: "Researching",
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
      title: "Researching",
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
  returnTo: REST,
});

const BRIEF_HINT = "Tap live  Scroll pages  Hold speak  2xTap back";

// The brief the owner read before a real conversation, with the company line and the beliefs
// it now carries.
const OWNER_BRIEF: Brief = {
  ...FIXTURE_BRIEF,
  person: {
    name: "Matthew Prince",
    company: "Cloudflare",
    headline: "Co-founder and CEO of Cloudflare",
    companyLine:
      "Cloudflare runs a global network that secures and speeds up websites, apps, and AI agents.",
  },
  goal: "an internship as an AI engineer",
  beliefs: [
    "Believes AI makes early-career talent more valuable",
    "Bets the web must be rebuilt for agent traffic",
  ],
  hooks: [
    {
      text: "Cloudflare blog: one year into the goal of 1,111 interns in 2026.",
      source: "blog.cloudflare.com, Sep 2026",
    },
    {
      text: "Talked about AI agents reshaping the internet, 1,000x agent traffic.",
      source: "X, Nov 2026",
    },
    {
      text: "On TBPN: betting on young, AI-fluent talent and the Cloudflare OS initiative.",
      source: "thepodcastsummary.com, Jun 2026",
    },
  ],
  history: [],
};

describe("brief", () => {
  test.each([
    [
      0,
      "Elena Volkova - TonX 1/5",
      [
        "Runs ecosystem and Demo Day selection at TonX, the TON",
        "accelerator",
        "TonX funds and mentors early teams building on TON",
        "Goal: get a Demo Day slot",
        "Beliefs",
        "- Believes real users matter more than a polished deck",
        "- Bets the next crypto apps will be worn, not held",
      ],
    ],
    [
      1,
      "Elena Volkova - TonX 2/5",
      [
        "Recent",
        "- Posted that TonX Demo Day wants hardware teams with",
        "  real users",
        "- Said on a panel that wearables are the next app",
        "  surface",
        "- Asked founders to send traction before pitching, not",
        "  after",
      ],
    ],
    [
      2,
      "Elena Volkova - TonX 3/5",
      [
        "Your angle",
        "- You shipped a mobile app with 1,200 weekly users, the",
        "  kind of traction she asks for",
        "- Your G2 plugin is a wearable app, the surface she",
        "  called next",
      ],
    ],
    [
      3,
      "Elena Volkova - TonX 4/5",
      [
        "Open with",
        "Elena, you said wearables are the next app surface. I",
        "built one on G2.",
        "",
        "Ask",
        "Can we get a five-minute slot at TonX Demo Day in",
        "December?",
      ],
    ],
    [
      4,
      "Elena Volkova - TonX 5/5",
      [
        "Avoid",
        "- Do not lead with the token idea; she dislikes",
        "  token-first pitches",
        "From your playbook",
        "- Led with the demo, not the deck. The partner asked a",
        "  follow-up.",
        "Research: rich, 3 sources",
      ],
    ],
  ])("page %i of the fixture brief", (page, title, body) => {
    expect(lens(stateOn(briefOf(FIXTURE_BRIEF, page)))).toEqual({ title, body, hint: BRIEF_HINT });
  });

  test("the owner's brief opens on who he is, what his company does, the goal, and what he believes, then what he did lately", () => {
    expect([0, 1].map((page) => lens(stateOn(briefOf(OWNER_BRIEF, page))))).toEqual([
      {
        title: "Matthew Prince - Cloudflare 1/5",
        body: [
          "Co-founder and CEO of Cloudflare",
          "Cloudflare runs a global network that secures and speeds",
          "up websites, apps, and AI agents.",
          "Goal: an internship as an AI engineer",
          "Beliefs",
          "- Believes AI makes early-career talent more valuable",
          "- Bets the web must be rebuilt for agent traffic",
        ],
        hint: BRIEF_HINT,
      },
      {
        title: "Matthew Prince - Cloudflare 2/5",
        body: [
          "Recent",
          "- Cloudflare blog: one year into the goal of 1,111",
          "  interns in 2026.",
          "- Talked about AI agents reshaping the internet, 1,000x",
          "  agent traffic.",
          "- On TBPN: betting on young, AI-fluent talent and the",
          "  Cloudflare OS initiative.",
        ],
        hint: BRIEF_HINT,
      },
    ]);
    const shown = [0, 1].flatMap((page) => lens(stateOn(briefOf(OWNER_BRIEF, page))).body ?? []);
    expect(shown.join("\n")).not.toMatch(/\.\.\.|thepodcastsummary|blog\.cloudflare|\(/);
  });

  test("a brief with every optional part empty has no recent page and keeps the headline, opener, and coverage", () => {
    const bare: Brief = {
      ...FIXTURE_BRIEF,
      person: { name: "Elena Volkova", company: "", headline: "Runs ecosystem at TonX" },
      goal: "",
      hooks: [],
      beliefs: [],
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
      { title: "Elena Volkova 1/4", body: ["Runs ecosystem at TonX"], hint: BRIEF_HINT },
      { title: "Elena Volkova 2/4", body: ["Your angle"], hint: BRIEF_HINT },
      { title: "Elena Volkova 3/4", body: ["Open with", "Hi Elena."], hint: BRIEF_HINT },
      { title: "Elena Volkova 4/4", body: ["Research: thin, 0 sources"], hint: BRIEF_HINT },
    ]);
  });

  test("with no company line and no beliefs the first page is the person line and the goal, with nothing added", () => {
    const { beliefs: _, ...stored } = FIXTURE_BRIEF;
    const { companyLine: __, ...person } = FIXTURE_BRIEF.person;
    const body = [
      "Runs ecosystem and Demo Day selection at TonX, the TON",
      "accelerator",
      "Goal: get a Demo Day slot",
    ];
    expect(lens(stateOn(briefOf({ ...stored, person }, 0))).body).toEqual(body);
    expect(lens(stateOn(briefOf({ ...stored, person, beliefs: [] }, 0))).body).toEqual(body);
  });

  test("a belief that does not fit the lines left is left off whole, and so is the heading when none fits", () => {
    const person = {
      ...FIXTURE_BRIEF.person,
      companyLine: "TonX funds and mentors early teams building on TON, from Dubai and Singapore",
    };
    const long =
      "Believes hardware founders should show weekly retention before they ask for a slot";
    const head = [
      "Runs ecosystem and Demo Day selection at TonX, the TON",
      "accelerator",
      "TonX funds and mentors early teams building on TON, from",
      "Dubai and Singapore",
      "Goal: get a Demo Day slot",
    ];
    expect(
      lens(stateOn(briefOf({ ...FIXTURE_BRIEF, person, beliefs: [long, "Bets on wearables"] }, 0)))
        .body,
    ).toEqual([...head, "Beliefs", "- Bets on wearables"]);
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, person, beliefs: [long] }, 0))).body).toEqual(
      head,
    );
  });

  test("a goal too long for its two lines is cut back to its clause, not ended with an ellipsis", () => {
    const goal =
      "get a five-minute Demo Day slot in December, and an introduction to the two partners who run hardware selection at TonX";
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, goal }, 0))).body?.slice(3, 5)).toEqual([
      "Goal: get a five-minute Demo Day slot in December",
      "Beliefs",
    ]);
  });

  test("a hook that does not fit the lines left is left off whole, and a later line that fits is shown", () => {
    const [first, second, third] = OWNER_BRIEF.hooks;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("the owner's brief has three hooks");
    }
    const brief: Brief = {
      ...OWNER_BRIEF,
      hooks: [
        first,
        second,
        { ...third, text: `${third.text} He said it twice, and once more on stage.` },
        third,
      ],
      history: ['TG Nov 2: "Let\'s sync in Dubai"'],
    };
    expect(lens(stateOn(briefOf(brief, 1))).body).toEqual([
      "Recent",
      "- Cloudflare blog: one year into the goal of 1,111",
      "  interns in 2026.",
      "- Talked about AI agents reshaping the internet, 1,000x",
      "  agent traffic.",
      "- On TBPN: betting on young, AI-fluent talent and the",
      "  Cloudflare OS initiative.",
    ]);
  });

  test("history follows the hooks while lines are left, each line whole behind its mark", () => {
    const brief: Brief = {
      ...OWNER_BRIEF,
      hooks: OWNER_BRIEF.hooks.slice(0, 1),
      history: [
        'Email Oct 1: "Thanks for the note, send me the notes on speculative decoding"',
        "Met at the Cloudflare Connect afterparty, where he asked about the inference notes and the interns",
        "Met at Connect",
      ],
    };
    expect(lens(stateOn(briefOf(brief, 1))).body).toEqual([
      "Recent",
      "- Cloudflare blog: one year into the goal of 1,111",
      "  interns in 2026.",
      'Before: Email Oct 1: "Thanks for the note, send me the',
      '        notes on speculative decoding"',
      "Before: Met at Connect",
    ]);
    expect(lens(stateOn(briefOf({ ...brief, hooks: [] }, 1))).title).toBe(
      "Matthew Prince - Cloudflare 2/5",
    );
  });

  test("an opener of three lines and an ask of two fill the page whole, and one source is singular", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      opener: "word ".repeat(33).trim(),
      ask: "ask ".repeat(28).trim(),
      sources: FIXTURE_BRIEF.sources.slice(0, 1),
    };
    expect(lens(stateOn(briefOf(brief, 3))).body).toEqual([
      "Open with",
      "word word word word word word word word word word word",
      "word word word word word word word word word word word",
      "word word word word word word word word word word word",
      "Ask",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask ask",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask ask",
    ]);
    expect(lens(stateOn(briefOf(brief, 4))).body?.at(-1)).toBe("Research: rich, 1 source");
  });

  test("an ask that does not fit under the opener is left off whole, never cut", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      opener: "word ".repeat(33).trim(),
      ask: "ask ".repeat(29).trim(),
    };
    expect(lens(stateOn(briefOf(brief, 3))).body).toEqual([
      "Open with",
      "word word word word word word word word word word word",
      "word word word word word word word word word word word",
      "word word word word word word word word word word word",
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
    expect(lens(stateOn(briefOf(brief, 2))).body).toEqual([
      "Your angle",
      "- You build computer use, search, and evaluation systems",
      "  at TurboML, and he is building a stack for the agentic",
      "  era.",
      "- Your harness engineering for agents fits his Build",
      "  pitch for developers.",
    ]);
  });

  test("three angle lines of two lens lines each fill the page whole", () => {
    const angle = [
      "You build agent replay at TurboML, and he says agents need observability to be trusted at work.",
      "Three TurboML teams run your replay tool in CI, the developer adoption his Build keynote asked.",
      "You shipped smolGPT, a small open model, and he said small models run most agent work.",
    ];
    expect(angle.map((line) => fitsSlot(line, BRIEF_SLOTS.angle))).toEqual([true, true, true]);
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, angle }, 2))).body).toEqual([
      "Your angle",
      "- You build agent replay at TurboML, and he says agents",
      "  need observability to be trusted at work.",
      "- Three TurboML teams run your replay tool in CI, the",
      "  developer adoption his Build keynote asked.",
      "- You shipped smolGPT, a small open model, and he said",
      "  small models run most agent work.",
    ]);
  });

  test("angle lines that need more than the page keep the earlier ones whole and leave the last off", () => {
    const angle = [
      "You build computer use, search, and evaluation systems at TurboML, and he is building a stack for the agentic era.",
      "You build agent replay at TurboML, and he says agents need observability to be trusted at work.",
      "You shipped smolGPT, a small open model, and he said small models run most agent work.",
    ];
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, angle }, 2))).body).toEqual([
      "Your angle",
      "- You build computer use, search, and evaluation systems",
      "  at TurboML, and he is building a stack for the agentic",
      "  era.",
      "- You build agent replay at TurboML, and he says agents",
      "  need observability to be trusted at work.",
    ]);
  });

  test("a lesson that does not fit beside the avoid line is left off whole, and a heading with nothing under it is not shown", () => {
    const lessons = [
      "Led with the demo, not the deck. The partner asked a follow-up.",
      "Bring retention numbers, not only user counts, to accelerator leads.",
    ];
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, lessons }, 4))).body).toEqual([
      "Avoid",
      "- Do not lead with the token idea; she dislikes",
      "  token-first pitches",
      "From your playbook",
      "- Led with the demo, not the deck. The partner asked a",
      "  follow-up.",
      "Research: rich, 3 sources",
    ]);
    expect(lens(stateOn(briefOf({ ...FIXTURE_BRIEF, avoid: [], lessons }, 4))).body).toEqual([
      "From your playbook",
      "- Led with the demo, not the deck. The partner asked a",
      "  follow-up.",
      "- Bring retention numbers, not only user counts, to",
      "  accelerator leads.",
      "Research: rich, 3 sources",
    ]);
    const huge = [`${"word ".repeat(80)}end`];
    expect(
      lens(stateOn(briefOf({ ...FIXTURE_BRIEF, avoid: huge, lessons: huge }, 4))).body,
    ).toEqual(["Research: rich, 3 sources"]);
  });

  test("a long name is cut so the page marker stays", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, name: "Maximiliana ".repeat(6).trim() },
    };
    expect(lens(stateOn(briefOf(brief, 1))).title).toBe(
      "Maximiliana Maximiliana Maximiliana Maximiliana... 2/5",
    );
  });

  test("fields far longer than the relay writes never exceed the body or line budget, and none is cut", () => {
    const long = (word: string) => Array.from({ length: 40 }, () => word).join(" ");
    const huge: Brief = {
      ...FIXTURE_BRIEF,
      person: {
        name: long("Maximiliana"),
        company: long("Conglomerate"),
        role: long("Director"),
        headline: long("headline"),
        companyLine: long("company"),
      },
      goal: long("goal"),
      hooks: Array.from({ length: BRIEF_LIMITS.hooks }, () => ({
        text: long("hook"),
        source: long("source"),
      })),
      beliefs: Array.from({ length: BRIEF_LIMITS.beliefs }, () => long("belief")),
      history: Array.from({ length: BRIEF_LIMITS.history }, () => long("history")),
      angle: Array.from({ length: BRIEF_LIMITS.angle }, () => "x".repeat(400)),
      opener: long("opener"),
      ask: long("ask"),
      avoid: Array.from({ length: BRIEF_LIMITS.avoid }, () => long("avoid")),
      lessons: Array.from({ length: BRIEF_LIMITS.lessons }, () => long("lesson")),
    };
    for (const page of [0, 1, 2, 3, 4]) {
      const spec = render(stateOn(briefOf(huge, page), { notice: long("notice") }));
      const [title, body, hint] = spec.texts.map((box) => box.content.split("\n"));
      expect(title).toEqual([expect.stringMatching(new RegExp(` ${page + 1}/5$`))]);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBeLessThanOrEqual(LENS_BODY_LINES);
      expect(body?.join("\n")).not.toContain("...");
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LENS_LINE_CHARS);
      }
    }
    expect([0, 1, 2, 3, 4].map((page) => lens(stateOn(briefOf(huge, page))).body)).toEqual([
      lensWrap(long("headline")),
      [
        "Recent",
        "- hook hook hook hook hook hook hook hook hook hook hook",
        "  hook hook hook hook hook hook hook hook hook hook hook",
        "  hook hook hook hook hook hook hook hook hook hook hook",
        "  hook hook hook hook hook hook hook",
      ],
      ["Your angle"],
      ["Open with", ...lensWrap(long("opener"))],
      ["Research: rich, 3 sources"],
    ]);
  });

  test("prepared answers get If asked pages, two to a page, between the say page and the watch page", () => {
    const brief: Brief = { ...TIM_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] };
    expect([4, 5, 6].map((page) => lens(stateOn(briefOf(brief, page))))).toEqual([
      {
        title: "If asked - Tim Cook - Apple 5/7",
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
        title: "If asked - Tim Cook - Apple 6/7",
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
        title: "Tim Cook - Apple 7/7",
        body: lens(stateOn(briefOf(FIXTURE_BRIEF, 4))).body,
        hint: BRIEF_HINT,
      },
    ]);
  });

  test.each([
    [0, ["1/5", "2/5", "3/5", "4/5", "5/5"]],
    [1, ["1/6", "2/6", "3/6", "4/6", "If asked 5/6", "6/6"]],
    [2, ["1/6", "2/6", "3/6", "4/6", "If asked 5/6", "6/6"]],
    [3, ["1/7", "2/7", "3/7", "4/7", "If asked 5/7", "If asked 6/7", "7/7"]],
    [4, ["1/7", "2/7", "3/7", "4/7", "If asked 5/7", "If asked 6/7", "7/7"]],
  ])("with %i prepared answers the titles are %j", (count, titles) => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, company: "" },
      ifAsked: FIXTURE_IF_ASKED.slice(0, count),
    };
    expect(
      titles.map((_, page) =>
        (lens(stateOn(briefOf(brief, page))).title ?? "")
          .replace("Elena Volkova ", "")
          .replace("If asked - ", "If asked "),
      ),
    ).toEqual(titles);
  });

  test("an odd prepared answer has the last If asked page to itself", () => {
    const brief: Brief = { ...FIXTURE_BRIEF, ifAsked: FIXTURE_IF_ASKED.slice(0, 3) };
    expect(lens(stateOn(briefOf(brief, 5))).body).toEqual([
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
    const spec = render(stateOn(briefOf(brief, 4)));
    const [title, body] = spec.texts.map((box) => box.content.split("\n"));
    expect(title).toEqual(["If asked - Maximiliana Maximiliana Maximiliana... 5/6"]);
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
      expect(line.length).toBeLessThanOrEqual(LENS_LINE_CHARS);
    }
  });

  test("a prepared answer that needs a third line is shown whole, and the one after it is left off", () => {
    const answer =
      "I would rather show you than tell you. My interpretability notes cover speculative decoding methods.";
    const [first, second] = FIXTURE_IF_ASKED;
    if (first === undefined || second === undefined) throw new Error("no prepared answers");
    const brief: Brief = { ...FIXTURE_BRIEF, ifAsked: [{ ...first, answer }, second] };
    expect(lens(stateOn(briefOf(brief, 4))).body).toEqual([
      "Q: What retention do you have, not just users?",
      "I would rather show you than tell you. My",
      "interpretability notes cover speculative decoding",
      "methods.",
    ]);
  });

  test("the researching and brief screens use the home page's boxes", () => {
    const layout = (screen: Screen) => {
      const page = render(stateOn(screen));
      return { captureId: page.captureId, boxes: page.texts.map(({ content: _, ...box }) => box) };
    };
    const home = layout(REST);
    expect(layout(researchingOf(SOURCES_STARTED))).toEqual(home);
    expect(layout(briefOf(FIXTURE_BRIEF, 2))).toEqual(home);
  });
});

// Random briefs as the relay writes them, every line within its slot, in made-up words that no
// two lines share. On every page each line of the brief is there whole or not there at all,
// nothing ends in an ellipsis, and the lines the wearer cannot do without are always there.
describe("brief pages, for any brief the relay writes", () => {
  const BRIEFS = 400;
  const SEED = 20261129;

  function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const next = random(SEED);
  const upTo = (max: number) => Math.floor(next() * (max + 1));
  let words = 0;
  const word = () =>
    `z${(words++).toString(36)}${"Z".repeat(upTo(9))}${["", "", "", ",", ".", ";"][upTo(5)]}`;

  // A line of up to `most` words that still fits, so some lines fill their slot to the last word.
  function lineIn(fits: (line: string) => boolean, most = 30): string {
    let line = word();
    for (let count = upTo(most); count > 0; count--) {
      const longer = `${line} ${word()}`;
      if (!fits(longer)) break;
      line = longer;
    }
    return line;
  }
  const slotted = (slot: LensSlot) => lineIn((line) => fitsSlot(line, slot));
  const list = (max: number, slot: LensSlot) =>
    Array.from({ length: upTo(max) }, () => slotted(slot));

  function randomBrief(): Brief {
    const coin = () => next() < 0.5;
    return {
      ...FIXTURE_BRIEF,
      person: {
        name: "Elena Volkova",
        company: "TonX",
        headline: slotted(BRIEF_SLOTS.headline),
        ...(coin() ? { companyLine: slotted(BRIEF_SLOTS.companyLine) } : {}),
      },
      goal: coin() ? slotted(BRIEF_SLOTS.goal) : "",
      hooks: list(BRIEF_LIMITS.hooks, BRIEF_SLOTS.hook).map((text) => ({ text, source: "X" })),
      ...(coin() ? { beliefs: list(BRIEF_LIMITS.beliefs, BRIEF_SLOTS.belief) } : {}),
      history: list(BRIEF_LIMITS.history, BRIEF_SLOTS.history),
      angle: list(BRIEF_LIMITS.angle, BRIEF_SLOTS.angle),
      opener: slotted(BRIEF_SLOTS.opener),
      ask: coin() ? slotted(BRIEF_SLOTS.ask) : "",
      avoid: list(BRIEF_LIMITS.avoid, BRIEF_SLOTS.avoid),
      lessons: list(BRIEF_LIMITS.lessons, BRIEF_SLOTS.lesson),
      ifAsked: Array.from({ length: upTo(5) }, () => ({
        question: lineIn((line) => line.length <= IF_ASKED_LIMITS.question, 6),
        answer: lineIn(
          (line) =>
            line.length <= IF_ASKED_LIMITS.answer &&
            lensWrap(line).length <= IF_ASKED_LIMITS.answerLines,
        ),
      })),
    };
  }

  // The lines of the brief a page is for: those it always has room for, and the rest.
  function linesOf(brief: Brief, page: BriefPage): { always: string[]; rest: string[] } {
    const [firstAvoid = "", ...avoid] = brief.avoid;
    const [firstLesson = "", ...lessons] = brief.lessons;
    switch (page.kind) {
      case "who":
        return {
          always: [brief.person.headline, brief.person.companyLine ?? "", brief.goal],
          rest: brief.beliefs ?? [],
        };
      case "recent":
        return {
          always: [brief.hooks[0]?.text ?? brief.history[0] ?? ""],
          rest: [...brief.hooks.map(({ text }) => text), ...brief.history],
        };
      case "angle":
        return { always: brief.angle, rest: [] };
      case "say":
        return { always: [brief.opener, brief.ask], rest: [] };
      case "if_asked":
        return {
          always: page.items.flatMap(({ question, answer }) => [question, answer]),
          rest: [],
        };
      case "watch":
        return { always: [firstAvoid, firstLesson], rest: [...avoid, ...lessons] };
    }
  }

  test("every line is whole or absent, and none ends in an ellipsis", () => {
    const problems: string[] = [];
    const seen = { left: 0, shown: 0, pages: new Set<string>() };
    for (let index = 0; index < BRIEFS; index++) {
      const brief = randomBrief();
      for (const [number, page] of briefPages(brief).entries()) {
        const body = lens(stateOn(briefOf(brief, number))).body ?? [];
        const drawn = new Set(body.flatMap((line) => line.trim().split(/\s+/)));
        const shownOf = (line: string) => line.split(" ").filter((part) => drawn.has(part)).length;
        const where = `brief ${index} ${page.kind}: ${body.join(" / ")}`;
        if (body.length > LENS_BODY_LINES) problems.push(`too many lines, ${where}`);
        if (body.some((line) => line.length > LENS_LINE_CHARS)) problems.push(`too wide, ${where}`);
        if (body.join("\n").includes("...")) problems.push(`an ellipsis, ${where}`);
        const { always, rest } = linesOf(brief, page);
        for (const line of always.filter((text) => text !== "")) {
          if (shownOf(line) !== line.split(" ").length)
            problems.push(`"${line}" missing, ${where}`);
        }
        for (const line of rest) {
          const count = shownOf(line);
          if (count !== 0 && count !== line.split(" ").length)
            problems.push(`"${line}" cut, ${where}`);
          if (count === 0) seen.left += 1;
          else seen.shown += 1;
        }
        seen.pages.add(page.kind);
      }
    }
    expect(problems).toEqual([]);
    expect([...seen.pages].sort()).toEqual(["angle", "if_asked", "recent", "say", "watch", "who"]);
    expect(seen.left).toBeGreaterThan(BRIEFS / 4);
    expect(seen.shown).toBeGreaterThan(BRIEFS);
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
const LIVE_HINT = "Scroll brief  2xTap end";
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
      "Listening - Tim Cook",
      ["Starting...", "", ...OPENER_LINES],
    ],
    [
      "listening before the wearer has spoken, which holds the opener",
      liveOf({ wearerSpoke: false, lastThem: "Hi, I'm Tim." }),
      "Listening - Tim Cook",
      ["", "", ...OPENER_LINES],
    ],
    [
      "listening before the wearer has spoken, with no opener, which holds the ask",
      liveOf({ wearerSpoke: false, brief: { ...TIM_BRIEF, opener: "" } }),
      "Listening - Tim Cook",
      ["", "", ...ASK_LINES],
    ],
    [
      "listening with nothing heard after the wearer has spoken, which holds the ask",
      liveOf(),
      "Listening - Tim Cook",
      ["", "", ...ASK_LINES],
    ],
    [
      "listening while words arrive",
      liveOf({ heard: { text: "So what are you", atMs: NOW_MS } }),
      "Listening - Tim Cook",
      ["Hearing: So what are you", "", ...ASK_LINES],
    ],
    [
      "analyzing a turn that ended, which keeps its words in the bar and the ask on the card",
      liveOf({ heard: THEM, turn: pending(THEM_LINE) }),
      "Analyzing...",
      [`Hearing: ${THEM_LINE}`, "", ...ASK_LINES],
    ],
    [
      "analyzing a turn while newer words arrive",
      liveOf({ heard: { text: "And who pays", atMs: NOW_MS }, turn: pending(THEM_LINE) }),
      "Analyzing...",
      ["Hearing: And who pays", "", ...ASK_LINES],
    ],
    [
      "a say cue",
      liveOf({ cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }) }),
      "Say this",
      ["", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an ask cue whose line is not known",
      liveOf({ cue: shown(ASK_CUE) }),
      "Ask this",
      ["", "", ASK_CUE.text],
    ],
    ["a fact cue", liveOf({ cue: shown(FACT_CUE) }), "Use this", ["", "", FACT_CUE.text]],
    [
      "a steer cue",
      liveOf({ cue: shown({ id: "s", kind: "steer", text: "Back to the pilot." }) }),
      "Steer",
      ["", "", "Back to the pilot."],
    ],
    [
      "an earlier cue while a newer line is heard",
      liveOf({
        cue: shown(ASK_CUE, NOW_MS, { earlier: true, re: THEM_LINE }),
        heard: { text: "And who pays", atMs: NOW_MS },
      }),
      "Ask this (earlier)",
      ["", "", ASK_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "a cue while their next turn is analyzing, which keeps the card and marks the title",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: "And who pays", atMs: NOW_MS },
        turn: pending("And who pays"),
      }),
      "Say this ~",
      ["", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an earlier cue while their next turn is analyzing",
      liveOf({ cue: shown(ASK_CUE, NOW_MS, { earlier: true }), turn: pending("And who pays") }),
      "Ask this (earlier) ~",
      ["", "", ASK_CUE.text],
    ],
    [
      "a recovery while their next turn is analyzing",
      liveOf({ cue: shown(RISK_CUE), turn: pending("And who pays") }),
      "Recover - say this ~",
      ["", "", "Fair. Nothing is recorded or stored, and I tell people", "before we start."],
    ],
    [
      "a cue with a newer one waiting behind it",
      liveOf({ cue: shown(SAY_CUE), pendingCue: { cue: ASK_CUE, re: null } }),
      "Say this ~",
      ["", "", SAY_CUE.text],
    ],
    [
      "a turn ending over a stale cue, which analyzes it",
      liveOf({ cue: shown(SAY_CUE, NOW_MS - 25_001), turn: pending(THEM_LINE) }),
      "Analyzing...",
      ["", "", ...ASK_LINES],
    ],
    [
      "a recovery",
      liveOf({ cue: shown(RISK_CUE, NOW_MS, { re: "Glasses like these feel creepy." }) }),
      "Recover - say this",
      [
        "",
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
      "Listening - Tim Cook",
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
    ["starting", bare({ phase: "starting" }), "Listening", ["Starting..."]],
    ["listening", bare({}), "Listening", [""]],
    ["analyzing", bare({ turn: pending(THEM_LINE) }), "Analyzing...", [""]],
    [
      "a suggestion",
      bare({ cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }) }),
      "Say this",
      ["", "", SAY_CUE.text, "", "", "", `Re: ${THEM_LINE}`],
    ],
    [
      "an earlier suggestion",
      bare({ cue: shown(SAY_CUE, NOW_MS, { earlier: true }) }),
      "Say this (earlier)",
      ["", "", SAY_CUE.text],
    ],
    [
      "a recovery",
      bare({ cue: shown(RISK_CUE) }),
      "Recover - say this",
      ["", "", "Fair. Nothing is recorded or stored, and I tell people", "before we start."],
    ],
  ])("without a brief, which leaves nothing to scroll to, %s", (_, screen, title, body) => {
    expect(lens(stateOn(screen))).toEqual({ title, body, hint: "2xTap end" });
  });

  test.each<[string, LiveScreen, string]>([
    [
      "a suggestion while words arrive, which keeps the card still",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: `${THEM_LINE} And who pays?`, atMs: NOW_MS },
      }),
      "",
    ],
    [
      "a recovery while words arrive",
      liveOf({ cue: shown(RISK_CUE, NOW_MS, { re: THEM_LINE }), heard: THEM }),
      "",
    ],
    [
      "an earlier suggestion while their next turn is analyzing",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { earlier: true, re: THEM_LINE }),
        heard: { text: "And who pays?", atMs: NOW_MS },
        turn: pending("And who pays?"),
      }),
      "",
    ],
    [
      "the wearer saying the cue",
      liveOf({
        cue: shown(SAY_CUE, NOW_MS, { re: THEM_LINE }),
        heard: { text: SAY_CUE.text, atMs: NOW_MS },
      }),
      "",
    ],
    [
      "a turn being analyzed whose words are heard",
      liveOf({
        heard: { text: "so, what are you building on the glasses", atMs: NOW_MS },
        turn: pending(THEM_LINE),
      }),
      "Hearing: so, what are you building on the glasses",
    ],
    [
      "a turn being analyzed whose words are only the start of the heard words",
      liveOf({
        heard: { text: `${THEM_LINE} And who pays?`, atMs: NOW_MS },
        turn: pending(THEM_LINE),
      }),
      "Hearing: are you building on the glasses? And who pays?",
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
      "Say this",
      "Say this",
      "Say this",
      "Say this ~",
    ]);
  });

  test("a brief with no ask leaves the body empty while listening", () => {
    expect(lens(stateOn(liveOf({ brief: { ...TIM_BRIEF, ask: "" } }))).body).toEqual([""]);
  });

  test.each([
    ["3999 ms", 3999, ["Hearing: So what are you", "", ...ASK_LINES]],
    ["4000 ms", 4000, ["", "", ...ASK_LINES]],
  ])("words last heard %s ago", (_, ageMs, body) => {
    const screen = liveOf({ heard: { text: "So what are you", atMs: NOW_MS } });
    expect(lens(stateOn(screen, { nowMs: NOW_MS + ageMs })).body).toEqual(body);
  });

  test("the bar keeps the newest whole words, with no ellipsis for the oldest", () => {
    const text = "So what are you building on the glasses, and who is it really for in the end?";
    expect(lens(stateOn(liveOf({ heard: { text, atMs: NOW_MS } }))).body?.[0]).toBe(
      "Hearing: glasses, and who is it really for in the end?",
    );
  });

  test("the title no longer counts minutes", () => {
    expect(lens(stateOn(liveOf(), { nowMs: NOW_MS + 12 * 60_000 })).title).toBe(
      "Listening - Tim Cook",
    );
  });

  test("a brief page shows the same body the brief screen shows, under the minutes", () => {
    const screen = liveOf({ cue: shown(SAY_CUE), view: { kind: "brief", page: 2 } });
    expect(lens(stateOn(screen, { nowMs: NOW_MS + 61_000 }))).toEqual({
      title: "Live - Tim Cook 1m",
      body: [
        "Your angle",
        "- You shipped a mobile app with 1,200 weekly users, the",
        "  kind of traction she asks for",
        "- Your G2 plugin is a wearable app, the surface she",
        "  called next",
      ],
      hint: "Scroll up to return  2xTap end",
    });
    for (const page of [0, 1, 2, 3, 4]) {
      expect(lens(stateOn(liveOf({ view: { kind: "brief", page } }))).body).toEqual(
        lens(stateOn(briefOf(TIM_BRIEF, page))).body,
      );
    }
  });

  test("the brief view shows the If asked pages the brief screen shows", () => {
    const brief: Brief = { ...TIM_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] };
    for (const page of [0, 1, 2, 3, 4, 5, 6]) {
      expect(lens(stateOn(liveOf({ brief, view: { kind: "brief", page } }))).body).toEqual(
        lens(stateOn(briefOf(brief, page))).body,
      );
    }
    expect(lens(stateOn(liveOf({ brief, view: { kind: "brief", page: 5 } }))).body?.[0]).toBe(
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
    ];
    const bodies = screens.map((screen) => {
      const page = render(stateOn(screen, { notice: "notice ".repeat(20) }));
      const [title, body, hint] = page.texts.map((box) => box.content.split("\n"));
      expect(title?.length).toBe(1);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBeLessThanOrEqual(LENS_BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LENS_LINE_CHARS);
      }
      return body;
    });
    expect(bodies[0]).toEqual([
      "",
      "",
      "a",
      "b".repeat(56),
      "c",
      `${"d".repeat(53)}...`,
      "Re: word word word word word word word word word word...",
    ]);
    expect(bodies[2]).toEqual([
      `Hearing: ${"x".repeat(47)}`,
      "",
      "Your ask: word word word word word word word word word",
      "word word word word word word word word word word word",
      "word word word word word word word word word word...",
    ]);
    expect(bodies[3]).toEqual(bodies[2]);
    expect(lens(stateOn(screens[2] ?? liveOf())).title).toBe(
      "Listening - Maximiliana Maximiliana Maximiliana...",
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
      title: "Say this",
      body: ["", "", 'Say "we\'re live" - then pause...', "", "", "", "Re: Cafe?"],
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
});
const DEBRIEF_HINT = "Tap save  Scroll more  2xTap back";

describe("wrapping up", () => {
  test("says the debrief is being written", () => {
    expect(lens(stateOn(wrapping))).toEqual({
      title: "Wrapping up",
      body: ["Writing your debrief..."],
      hint: "2xTap skip",
    });
  });
});

describe("debrief", () => {
  test.each([
    [
      0,
      "Debrief - progress 1/4",
      [
        "Elena liked the G2 demo and wants traction numbers",
        "before offering a Demo Day slot.",
        "",
        "Next: Email Elena the traction numbers by Friday.",
      ],
    ],
    [
      1,
      "Debrief - progress 2/4",
      [
        "Went well",
        "+ Opened with her own quote about wearables",
        "+ Showed the demo on the glasses",
        "Do differently",
        "- Had no weekly retention number ready",
        "- Made the ask before she asked about users",
      ],
    ],
    [
      2,
      "Debrief - progress 3/4",
      [
        "Promised",
        "Me: Send weekly users and retention by Friday",
        "Them: Share the Demo Day application form",
      ],
    ],
    [
      3,
      "Debrief - progress 4/4",
      [
        "For your playbook",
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
      title: "Debrief - unclear",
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
    expect(lens(stateOn(debriefOf(debrief, 1))).title).toBe("Debrief - achieved 2/2");
    expect(lens(stateOn(debriefOf(debrief, 1))).body?.[0]).toBe("For your playbook");
  });

  test("one went-well line alone is enough for the second page, with no empty heading", () => {
    const debrief: Debrief = { ...FIXTURE_DEBRIEF, commitments: [], lessons: [], improve: [] };
    expect(lens(stateOn(debriefOf(debrief, 1)))).toEqual({
      title: "Debrief - progress 2/2",
      body: [
        "Went well",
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
      expect(title).toEqual([`Debrief - progress ${page + 1}/4`]);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBe(LENS_BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LENS_LINE_CHARS);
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
      "Went well",
      "+ well well well well well well well well well well well",
      "  well well well well well well well well well well well",
      "  well well well well well well well well well well...",
      "Do differently",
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
  returnTo: REST,
});

const countdownOf = (plan: ActionPlan, remainingMs: number): CountdownScreen => ({
  kind: "countdown",
  plan,
  endsAtMs: NOW_MS + remainingMs,
  returnTo: REST,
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
      title: "Debrief - save?",
      body: ["> Send (5s undo)", "  [x] Save conversation", "  [x] Notion: update Elena Volkova"],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("an unchecked item shows an empty box", () => {
    expect(lens(stateOn(previewOf(togglePlanItem(SAVE_PLAN, "conversation"), 1))).body).toEqual([
      "  Send (5s undo)",
      "> [ ] Save conversation",
      "  [x] Notion: update Elena Volkova",
    ]);
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(previewOf(SAVE_PLAN), { notice: "Cancelled" })).hint).toBe("Cancelled");
  });

  test("a debrief plan labels every coach action", () => {
    expect(lens(stateOn(previewOf(DEBRIEF)))).toEqual({
      title: "Debrief - save?",
      body: [
        "> Send (5s undo)",
        "  [x] Save conversation",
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

  test("a Telegram item names its destination", () => {
    const plan: ActionPlan = {
      ...DEBRIEF,
      items: [{ id: "telegram", enabled: true, action: { kind: "TELEGRAM_SEND_DEBRIEF" } }],
    };
    expect(lens(stateOn(previewOf(plan))).body).toEqual([
      "> Send (5s undo)",
      "  [x] Telegram: send debrief",
    ]);
  });
});

describe("countdown", () => {
  const ACTIONS = ["-> Save conversation", "-> Notion: update Elena Volkova"];

  test.each([
    [5000, "Sending in 5s", "[##########]"],
    [4001, "Sending in 5s", "[#########-]"],
    [4000, "Sending in 4s", "[########--]"],
    [1, "Sending in 1s", "[#---------]"],
    [0, "Sending in 1s", "[----------]"],
  ])("%i ms left reads %s with %s", (remainingMs, title, bar) => {
    expect(lens(stateOn(countdownOf(SAVE_PLAN, remainingMs)))).toEqual({
      title,
      body: [bar, ...ACTIONS],
      hint: "Touch to cancel",
    });
  });

  test("lists only the enabled items", () => {
    expect(lens(stateOn(countdownOf(togglePlanItem(DEBRIEF, "person"), 2500))).body).toEqual([
      "[#####-----]",
      "-> Save conversation",
      "-> Playbook: 2 lessons",
    ]);
  });
});

const EVERY_SCREEN: Screen[] = [
  REST,
  { kind: "recent", cursor: 1 },
  { kind: "listening", phase: "recording", transcript: "", returnTo: REST },
  {
    kind: "listening",
    phase: "thinking",
    transcript: "Elena from TonX",
    returnTo: REST,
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
  liveOf({ cue: shown(RISK_CUE) }),
  liveOf({ brief: null, briefId: null }),
  liveOf({ view: { kind: "brief", page: 2 } }),
  liveOf({ phase: "ending" }),
  wrapping,
  debriefOf(FIXTURE_DEBRIEF, 0),
  debriefOf(FIXTURE_DEBRIEF, 2),
  homeOn("brief:alex-chen"),
];

// Capitals compete with the content and cost about 15% of the line, so a title or a section
// label is sentence case and a name keeps the capitals it came with.
test("no title is in capitals and no body line is a label in capitals, on any screen", () => {
  const brief: Brief = { ...TIM_BRIEF, ifAsked: [...FIXTURE_IF_ASKED] };
  const cues = (["say", "ask", "fact", "steer"] as const).map((kind) =>
    liveOf({ cue: shown({ id: kind, kind, text: "Back to the pilot." }) }),
  );
  const states = [
    ...EVERY_SCREEN.map((screen) => stateOn(screen, { radar: WITH_RECENT })),
    ...cues.map((screen) => stateOn(screen)),
    ...briefPages(brief).map((_, page) => stateOn(briefOf(brief, page))),
    ...[0, 1, 2, 3].map((page) => stateOn(debriefOf(FIXTURE_DEBRIEF, page))),
    stateOn(REST, { link: "unpaired" }),
  ];
  const capitals = (line: string) => /[A-Z]{2}/.test(line) && line === line.toUpperCase();
  for (const state of states) {
    const { title = "", body = [] } = lens(state);
    expect(title).toMatch(/^[A-Z][a-z]/);
    expect(title).not.toMatch(/\b[A-Z]{2,}\b/);
    expect(body.filter(capitals)).toEqual([]);
  }
  expect(states.map((state) => lens(state).title).slice(0, 9)).toEqual([
    "Wingman",
    "Recent talks (3)",
    "Listening",
    "Thinking",
    "Debrief - save?",
    "Debrief - save?",
    "Sending in 5s",
    "Sending in 1s",
    "Researching",
  ]);
});

test("the title and hint are dimmer than the body on every screen", () => {
  for (const screen of EVERY_SCREEN) {
    expect(render(stateOn(screen)).texts.map((box) => [box.name, box.brightness])).toEqual([
      ["title", 3],
      ["body", undefined],
      ["hint", 2],
    ]);
  }
});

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
    REST,
    homeOn("brief:alex-chen"),
    homeOn("recent"),
    { kind: "recent", cursor: 2 },
    {
      kind: "listening",
      phase: "thinking",
      transcript: long("transcript"),
      returnTo: REST,
    },
  ];
  for (const screen of screens) {
    const page = render(stateOn(screen, { radar, notice: long("notice") }));
    const [title, body, hint] = page.texts.map((box) => box.content.split("\n"));
    expect(title?.length).toBe(1);
    expect(hint?.length).toBe(1);
    expect(body?.length).toBeLessThanOrEqual(LENS_BODY_LINES);
    const framing = [...(title ?? []), ...(hint ?? [])].map((line) => line.trimStart());
    for (const line of [...framing, ...(body ?? [])]) {
      expect(line.length).toBeLessThanOrEqual(LENS_LINE_CHARS);
    }
  }
});

test("the screens under the product's name centre their title and hint, and no other does", () => {
  const offCentre = (line: string) =>
    lensWidth(line) -
    lensWidth(line.trimStart()) -
    (DISPLAY.width - lensWidth(line.trimStart())) / 2;
  const framing = (state: AppState) =>
    render(state)
      .texts.filter((box) => box.name !== "body")
      .map((box) => box.content);
  const named = [
    stateOn(REST),
    stateOn(REST, { radar: WITH_RECENT }),
    stateOn(REST, { notice: "Could not save. Try again." }),
    stateOn(REST, { link: "offline" }),
    stateOn(REST, { link: "unpaired" }),
  ];
  for (const state of named) {
    for (const line of framing(state)) {
      expect(Math.abs(offCentre(line))).toBeLessThanOrEqual(lensWidth(" ") / 2);
    }
  }
  const others = EVERY_SCREEN.filter((screen) => screen.kind !== "home");
  expect(others.length).toBeGreaterThan(5);
  for (const screen of others) {
    for (const line of framing(stateOn(screen, { radar: WITH_RECENT }))) {
      expect(line).toBe(line.trimStart());
    }
  }
});

describe("link status", () => {
  const homeScreen = REST;

  test("unpaired says how to set up and offers the sample", () => {
    expect(lens(stateOn(homeScreen, { link: "unpaired" }))).toEqual({
      title: "Wingman",
      body: [
        "Not set up yet.",
        "On your phone, open Wingman in the Even app and",
        "tap Get started.",
        "",
        "Or tap to try a sample conversation first.",
      ],
      hint: "Tap sample  2xTap exit",
    });
  });

  test("unpaired hides any screen and any notice", () => {
    const brief: Screen = { kind: "brief", brief: FIXTURE_BRIEF, page: 1, returnTo: homeScreen };
    expect(lens(stateOn(brief, { link: "unpaired", notice: "Cancelled" }))).toEqual(
      lens(stateOn(homeScreen, { link: "unpaired" })),
    );
  });

  test.each(["offline", "connecting"] as const)(
    "%s keeps the last home page and says it is reconnecting",
    (link) => {
      expect(lens(stateOn(homeScreen, { link }))).toEqual({
        title: "Wingman",
        body: ["Next (8m): Alex Chen - Sequoia", "Brief Alex"],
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
    expect(lens(stateOn(homeScreen, { link })).hint).toBe(WAITING_HINT);
    expect(lens(stateOn(homeScreen, { link, radar: NO_MEETING })).hint).toBe(HOME_HINT);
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
