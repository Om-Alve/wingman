import {
  type ActionPlan,
  BRIEF_LIMITS,
  type Brief,
  type ContactDossier,
  CUE_MAX_CHARS,
  DEBRIEF_LIMITS,
  type Debrief,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  type ResearchStep,
  togglePlanItem,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { diffPage } from "../display/page-spec";
import { render } from "./render";
import type {
  AppState,
  BaseScreen,
  BriefScreen,
  CountdownScreen,
  DebriefScreen,
  LiveScreen,
  PreviewScreen,
  ResearchEntry,
  ResearchingScreen,
  Screen,
} from "./state";
import { ALEX, ELENA, INTRO_PLAN, NO_MEETING, NOW_MS, RADAR, stateOn } from "./test-fixtures";
import { BODY_LINES, LINE_CHARS } from "./text";

function lens(state: AppState) {
  const [title, body, hint] = render(state).texts.map((box) => box.content);
  return { title, body: body?.split("\n"), hint };
}

const dossierOf = (dossier: ContactDossier, page = 0): BaseScreen => ({
  kind: "dossier",
  dossier,
  page,
});

describe("radar", () => {
  test("shows the next meeting, the status line, and the menu", () => {
    expect(lens(stateOn({ kind: "radar", cursor: 0 }))).toEqual({
      title: "BACKCHANNEL - RADAR",
      body: [
        "NEXT (8m): ALEX CHEN - SEQUOIA",
        'Last TG Oct 12: "send traction"',
        "2 pending intros - 5 connected today",
        "> Open Alex dossier",
        "  Speak",
        "  Scan badge",
        "  Pending intros (2)",
      ],
      hint: "Tap open  Hold speak  2xTap exit",
    });
  });

  test("without a next meeting the first two lines collapse into one", () => {
    expect(lens(stateOn({ kind: "radar", cursor: 2 }, { radar: NO_MEETING })).body).toEqual([
      "No meeting coming up",
      "2 pending intros - 5 connected today",
      "  Speak",
      "  Scan badge",
      "> Pending intros (2)",
    ]);
  });

  test("minutes round to the nearest minute and read now once the meeting starts", () => {
    const at = (offsetMs: number) =>
      lens(stateOn({ kind: "radar", cursor: 0 }, { nowMs: NOW_MS + offsetMs })).body?.[0];
    expect(at(-20_000)).toBe("NEXT (8m): ALEX CHEN - SEQUOIA");
    expect(at(5 * 60_000)).toBe("NEXT (3m): ALEX CHEN - SEQUOIA");
    expect(at(8 * 60_000)).toBe("NEXT (now): ALEX CHEN - SEQUOIA");
    expect(at(9 * 60_000)).toBe("NEXT (now): ALEX CHEN - SEQUOIA");
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn({ kind: "radar", cursor: 0 }, { notice: "Relay down" })).hint).toBe(
      "Relay down",
    );
  });
});

describe("intros", () => {
  test("lists each pending intro with the cursor", () => {
    expect(lens(stateOn({ kind: "intros", cursor: 1 }))).toEqual({
      title: "PENDING INTROS (2)",
      body: ["  Elena <-> Alex: G2 distribution", "> Maya <-> Elena: Demo Day slot"],
      hint: "2xTap back",
    });
  });

  test("an empty list says so", () => {
    const radar = { ...RADAR, pendingIntros: [] };
    expect(lens(stateOn({ kind: "intros", cursor: 0 }, { radar }))).toEqual({
      title: "PENDING INTROS (0)",
      body: ["No pending intros"],
      hint: "2xTap back",
    });
  });
});

describe("dossier", () => {
  test("page 1 is the summary card", () => {
    expect(lens(stateOn(dossierOf(ELENA)))).toEqual({
      title: "ELENA VOLKOVA - TONX (Head of Ecosystem) [TG CRM]",
      body: [
        'Last TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
        "Mutual: @alexchen, @maya | Open ask: Demo Day slot",
        "Note: Prefers Telegram over email",
      ],
      hint: "Tap speak  Scroll older  2xTap back  1/2",
    });
  });

  test("page 2 lists older touchpoints", () => {
    expect(lens(stateOn(dossierOf(ALEX, 1)))).toEqual({
      title: "ALEX CHEN - SEQUOIA (Partner) [TG MAIL]",
      body: ['Gmail Sep 28: "Re: Backchannel deck"', 'TG Sep 3: "Ping me after Demo Day"'],
      hint: "Tap speak  Scroll older  2xTap back  2/2",
    });
  });

  test("a contact with no older touchpoints has one page and no scroll hint", () => {
    const bare: ContactDossier = { ...ALEX, touchpoints: [], mutuals: [], hooks: [], sources: [] };
    expect(lens(stateOn(dossierOf(bare)))).toEqual({
      title: "ALEX CHEN - SEQUOIA (Partner)",
      body: ['Last TG Oct 12: "send traction"'],
      hint: "Tap speak  2xTap back",
    });
  });
});

describe("scanning", () => {
  const scanning: Screen = { kind: "scanning", returnTo: { kind: "radar", cursor: 2 } };

  test("asks the wearer to point the phone at the code", () => {
    expect(lens(stateOn(scanning))).toEqual({
      title: "SCAN BADGE",
      body: ["Point your phone at the QR code", "on their badge or Telegram profile."],
      hint: "2xTap cancel",
    });
  });

  test("uses the radar page's boxes, so opening it is a text upgrade", () => {
    const radar = render(stateOn({ kind: "radar", cursor: 2 }));
    const page = render(stateOn(scanning));
    expect(page.captureId).toBe(radar.captureId);
    expect(page.texts.map(({ content: _, ...box }) => box)).toEqual([
      { id: 1, name: "title", x: 0, y: 0, width: 576, height: 36 },
      { id: 2, name: "body", x: 0, y: 40, width: 576, height: 192 },
      { id: 3, name: "hint", x: 0, y: 252, width: 576, height: 36 },
    ]);
    expect(radar.texts.map(({ content: _, ...box }) => box)).toEqual(
      page.texts.map(({ content: _, ...box }) => box),
    );
    expect(diffPage(radar, page).kind).toBe("upgrade");
  });
});

describe("listening", () => {
  const from = { kind: "radar", cursor: 0 } as const;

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
  returnTo: { kind: "radar", cursor: 0 },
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
  returnTo: { kind: "radar", cursor: 0 },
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
        "- Said on a panel that wearables are the next Telegram",
        "  Mini App surface (TOKEN2049 talk, Sep 19)...",
      ],
    ],
    [
      1,
      "ELENA VOLKOVA - TONX 2/4",
      [
        "YOUR ANGLE",
        "- You shipped a Telegram Mini App with 1,200 weekly",
        "  users, the kind of traction she asks for",
        "- Your G2 plugin is a wearable on Telegram, the surface",
        "  she called next",
      ],
    ],
    [
      2,
      "ELENA VOLKOVA - TONX 3/4",
      [
        "OPEN WITH",
        "Elena, you said wearables are the next Mini App surface.",
        "I built one on G2.",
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
      "word word word word word word word word word word wor...",
      "ASK",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask ask",
      "ask ask ask ask ask ask ask ask ask ask ask ask ask a...",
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

  test("a long name is cut so the page marker stays", () => {
    const brief: Brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, name: "Maximiliana ".repeat(6).trim() },
    };
    expect(lens(stateOn(briefOf(brief, 1))).title).toBe(
      "MAXIMILIANA MAXIMILIANA MAXIMILIANA MAXIMILIANA M... 2/4",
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
      "goal goal goal goal goal goal goal goal goal goal goa...",
    ]);
  });

  test("the researching and brief screens use the radar page's boxes", () => {
    const layout = (screen: Screen) => {
      const page = render(stateOn(screen));
      return { captureId: page.captureId, boxes: page.texts.map(({ content: _, ...box }) => box) };
    };
    const radar = layout({ kind: "radar", cursor: 0 });
    expect(layout(researchingOf(SOURCES_STARTED))).toEqual(radar);
    expect(layout(briefOf(FIXTURE_BRIEF, 2))).toEqual(radar);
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
  cueAtMs: null,
  cueRequestedAtMs: null,
  heard: null,
  startedAtMs: NOW_MS,
  endArmedAtMs: null,
  returnTo: briefOf(TIM_BRIEF, 0),
  ...overrides,
});
const THEM = { speaker: "them", text: "So what are you building on the glasses?" } as const;
const LIVE_HINT = "Tap cue  Scroll brief  2xTap end";

describe("live", () => {
  test.each<[string, LiveScreen, string[]]>([
    ["starting", liveOf({ phase: "starting" }), ["Starting..."]],
    ["listening with nothing yet", liveOf(), ["Listening..."]],
    ["a cue only", liveOf({ cue: SAY_CUE }), ["SAY", "Mention the 1,200 weekly Mini App users."]],
    [
      "a cue and the last line heard",
      liveOf({ cue: ASK_CUE, heard: THEM }),
      [
        "ASK",
        "Ask what she looks for in a Demo Day hardware team.",
        "",
        "Them: So what are you building on the glasses?",
      ],
    ],
    [
      "a line heard and no cue",
      liveOf({ heard: THEM }),
      ["Listening...", "", `Them: ${THEM.text}`],
    ],
    [
      "a request pending, which replaces the cue",
      liveOf({ cue: SAY_CUE, cueRequestedAtMs: NOW_MS, heard: THEM }),
      ["Thinking...", "", `Them: ${THEM.text}`],
    ],
    [
      "a request pending while starting",
      liveOf({ phase: "starting", cueRequestedAtMs: NOW_MS }),
      ["Thinking..."],
    ],
  ])("%s", (_, screen, body) => {
    expect(lens(stateOn(screen))).toEqual({ title: "LIVE - TIM COOK", body, hint: LIVE_HINT });
  });

  test("a brief page shows the same body the brief screen shows", () => {
    const screen = liveOf({ cue: SAY_CUE, view: { kind: "brief", page: 1 } });
    expect(lens(stateOn(screen))).toEqual({
      title: "LIVE - TIM COOK",
      body: [
        "YOUR ANGLE",
        "- You shipped a Telegram Mini App with 1,200 weekly",
        "  users, the kind of traction she asks for",
        "- Your G2 plugin is a wearable on Telegram, the surface",
        "  she called next",
      ],
      hint: "Scroll up for cue  2xTap end",
    });
    for (const page of [0, 1, 2, 3]) {
      expect(lens(stateOn(liveOf({ view: { kind: "brief", page } }))).body).toEqual(
        lens(stateOn(briefOf(TIM_BRIEF, page))).body,
      );
    }
  });

  test("ending says so and offers a way out", () => {
    expect(lens(stateOn(liveOf({ phase: "ending", cue: SAY_CUE, heard: THEM })))).toEqual({
      title: "LIVE - TIM COOK",
      body: ["Ending...", "", `Them: ${THEM.text}`],
      hint: "2xTap leave",
    });
  });

  test.each([
    [59_999, "LIVE - TIM COOK"],
    [60_000, "LIVE - TIM COOK 1m"],
    [119_999, "LIVE - TIM COOK 1m"],
    [600_000, "LIVE - TIM COOK 10m"],
  ])("after %i ms the title reads %s", (elapsedMs, title) => {
    expect(lens(stateOn(liveOf(), { nowMs: NOW_MS + elapsedMs })).title).toBe(title);
  });

  test("without a brief the title is LIVE", () => {
    expect(
      lens(stateOn(liveOf({ brief: null, briefId: null }), { nowMs: NOW_MS + 61_000 })).title,
    ).toBe("LIVE 1m");
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(liveOf(), { notice: "2xTap again to end" })).hint).toBe(
      "2xTap again to end",
    );
  });

  test("maximum-length cue and heard text stay inside the body and the line", () => {
    // Short words between full-width ones force the most lines 140 characters can take.
    const text = `a ${"b".repeat(56)} c ${"d".repeat(56)} ${"e".repeat(22)}`;
    const longest = { id: "cue-9", kind: "steer", text } as const;
    expect(text.length).toBe(CUE_MAX_CHARS);
    const heard = { speaker: "them", text: "word ".repeat(80).trim() } as const;
    const spec = render(
      stateOn(liveOf({ cue: longest, heard }), {
        nowMs: NOW_MS + 99 * 60_000,
        notice: "notice ".repeat(20),
      }),
    );
    const [title, body, hint] = spec.texts.map((box) => box.content.split("\n"));
    expect(body).toEqual([
      "STEER",
      "a",
      "b".repeat(56),
      "c",
      `${"d".repeat(53)}...`,
      "Them: word word word word word word word word word word",
      "word word word word word word word word word word wor...",
    ]);
    expect(title).toEqual(["LIVE - TIM COOK 99m"]);
    expect(hint?.length).toBe(1);
    for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
      expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
    }
    expect(body?.length).toBeLessThanOrEqual(BODY_LINES);
  });

  test("a long name is cut so the minutes stay", () => {
    const brief = { ...TIM_BRIEF, person: { ...TIM_BRIEF.person, name: "Maximiliana ".repeat(6) } };
    expect(lens(stateOn(liveOf({ brief }), { nowMs: NOW_MS + 12 * 60_000 })).title).toBe(
      "LIVE - MAXIMILIANA MAXIMILIANA MAXIMILIANA MAXIMI... 12m",
    );
  });

  test("relay text with curly quotes, dashes, and emoji reaches the lens as ASCII", () => {
    const cue = {
      id: "cue-9",
      kind: "say",
      text: "Say \u201cwe\u2019re live\u201d \u2014 then pause\u2026 \u{1F680}",
    } as const;
    const heard = { speaker: "them", text: "Caf\u00e9\u00a0demo?" } as const;
    expect(lens(stateOn(liveOf({ cue, heard }), { notice: "Saved \u2013 done" }))).toEqual({
      title: "LIVE - TIM COOK",
      body: ["SAY", 'Say "we\'re live" - then pause...', "", "Them: Cafe demo?"],
      hint: "Saved - done",
    });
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
      "DEBRIEF - PROGRESS 1/3",
      [
        "Elena liked the G2 demo and wants traction numbers",
        "before offering a Demo Day slot.",
        "+ Opened with her own quote about wearables",
        "- Had no weekly retention number ready",
        "Next: Email Elena the traction numbers by Friday.",
      ],
    ],
    [
      1,
      "DEBRIEF - PROGRESS 2/3",
      [
        "PROMISED",
        "Me: Send weekly users and retention by Friday",
        "Them: Share the Demo Day application form",
      ],
    ],
    [
      2,
      "DEBRIEF - PROGRESS 3/3",
      [
        "FOR YOUR PLAYBOOK",
        "- Bring retention numbers, not only user counts, to",
        "  accelerator leads.",
        "- Wait for the first question about users before making",
        "  the ask.",
        "+ Showed the demo on the glasses",
        "- Made the ask before she asked about users",
      ],
    ],
  ])("page %i of the fixture debrief", (page, title, body) => {
    expect(lens(stateOn(debriefOf(FIXTURE_DEBRIEF, page)))).toEqual({
      title,
      body,
      hint: DEBRIEF_HINT,
    });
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

  test("an empty commitments page is left out, so the playbook is page 2 of 2", () => {
    const debrief: Debrief = { ...FIXTURE_DEBRIEF, outcome: "achieved", commitments: [] };
    expect(lens(stateOn(debriefOf(debrief, 1))).title).toBe("DEBRIEF - ACHIEVED 2/2");
    expect(lens(stateOn(debriefOf(debrief, 1))).body?.[0]).toBe("FOR YOUR PLAYBOOK");
  });

  test("a second went-well line alone is enough for the playbook page", () => {
    const debrief: Debrief = { ...FIXTURE_DEBRIEF, commitments: [], lessons: [], improve: [] };
    expect(lens(stateOn(debriefOf(debrief, 1)))).toEqual({
      title: "DEBRIEF - PROGRESS 2/2",
      body: ["FOR YOUR PLAYBOOK", "+ Showed the demo on the glasses"],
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
    for (const page of [0, 1, 2]) {
      const spec = render(stateOn(debriefOf(huge, page), { notice: long("notice") }));
      const [title, body, hint] = spec.texts.map((box) => box.content.split("\n"));
      expect(title).toEqual([`DEBRIEF - PROGRESS ${page + 1}/3`]);
      expect(hint?.length).toBe(1);
      expect(body?.length).toBe(BODY_LINES);
      for (const line of [...(title ?? []), ...(body ?? []), ...(hint ?? [])]) {
        expect(line.length).toBeLessThanOrEqual(LINE_CHARS);
      }
    }
    expect(lens(stateOn(debriefOf(huge, 0))).body).toEqual([
      "recap recap recap recap recap recap recap recap recap",
      "recap recap recap recap recap recap recap recap recap...",
      "+ well well well well well well well well well well well",
      "  well well well well well well well well well well w...",
      "- better better better better better better better",
      "  better better better better better better better...",
      "Next: next next next next next next next next next ne...",
    ]);
  });
});

const previewOf = (plan: ActionPlan, cursor = 0): PreviewScreen => ({
  kind: "preview",
  plan,
  cursor,
  holdStartedAtMs: null,
  returnTo: { kind: "radar", cursor: 0 },
});

const countdownOf = (plan: ActionPlan, remainingMs: number): CountdownScreen => ({
  kind: "countdown",
  plan,
  endsAtMs: NOW_MS + remainingMs,
  returnTo: { kind: "radar", cursor: 0 },
});

const FOLLOW_UP: ActionPlan = {
  id: "plan-2",
  kind: "FOLLOW_UP",
  title: "Follow up with Elena",
  items: [
    {
      id: "msg",
      enabled: true,
      action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Great chat! Deck attached." },
    },
    {
      id: "save",
      enabled: false,
      action: { kind: "NOTION_SAVE_CONTACT", name: "Elena (TonX)", note: "G2 pilot" },
    },
    {
      id: "free",
      enabled: true,
      action: {
        kind: "GCAL_HOLD",
        title: "Coffee with Elena",
        startIso: "2026-11-26T11:00:00.000Z",
        endIso: "2026-11-26T11:30:00.000Z",
        free: true,
      },
    },
    {
      id: "busy",
      enabled: true,
      action: {
        kind: "GCAL_HOLD",
        title: "Coffee with Elena",
        startIso: "2026-11-29T07:05:00.000+04:00",
        endIso: "2026-11-29T07:35:00.000+04:00",
        free: false,
      },
    },
  ],
};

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
    {
      id: "recap",
      enabled: true,
      action: { kind: "TG_SELF_MESSAGE", text: "Recap: progress with Elena" },
    },
    {
      id: "draft",
      enabled: true,
      action: {
        kind: "GMAIL_DRAFT",
        to: "elena@tonx.example",
        subject: "Traction numbers",
        body: "Hi Elena, here are the numbers.",
      },
    },
  ],
};

describe("preview", () => {
  test("an intro plan shows Send, both items, and the opt-in text", () => {
    expect(lens(stateOn(previewOf(INTRO_PLAN)))).toEqual({
      title: "INTRO PREVIEW",
      body: [
        "> Send (5s undo)",
        "  [x] TG opt-in -> @alexchen",
        "  [x] Notion: Elena <-> Alex (Pending)",
        '"Want an intro to Elena (TonX) re: Even G2',
        'distribution?"',
      ],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("an unchecked item shows an empty box and its text is not quoted", () => {
    expect(lens(stateOn(previewOf(togglePlanItem(INTRO_PLAN, "opt-in"), 1))).body).toEqual([
      "  Send (5s undo)",
      "> [ ] TG opt-in -> @alexchen",
      "  [x] Notion: Elena <-> Alex (Pending)",
    ]);
  });

  test("a follow-up plan labels every action kind, with calendar times in UTC", () => {
    expect(lens(stateOn(previewOf(FOLLOW_UP, 3)))).toEqual({
      title: "FOLLOW-UP PREVIEW",
      body: [
        "  Send (5s undo)",
        "  [x] TG msg -> @elena_tonx",
        "  [ ] Notion: save Elena (TonX)",
        "> [x] Cal hold Thu 11:00 (free)",
        "  [x] Cal hold Sun 03:05 (busy)",
        '"Great chat! Deck attached."',
      ],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("a notice replaces the hint", () => {
    expect(lens(stateOn(previewOf(INTRO_PLAN), { notice: "Cancelled" })).hint).toBe("Cancelled");
  });

  test("a debrief plan labels every coach action", () => {
    expect(lens(stateOn(previewOf(DEBRIEF)))).toEqual({
      title: "DEBRIEF - SAVE?",
      body: [
        "> Send (5s undo)",
        "  [x] Notion: save conversation",
        "  [x] Notion: update Elena Volkova",
        "  [x] Playbook: 2 lessons",
        "  [x] TG: recap to me",
        "  [x] Gmail draft -> elena@tonx.example",
      ],
      hint: "Tap select  Hold 2s send  2xTap cancel",
    });
  });

  test("one lesson is singular and a draft without a recipient names none", () => {
    const plan: ActionPlan = {
      ...DEBRIEF,
      items: [
        {
          id: "lessons",
          enabled: true,
          action: { kind: "NOTION_ADD_LESSONS", lessons: ["Bring retention numbers."] },
        },
        {
          id: "draft",
          enabled: false,
          action: { kind: "GMAIL_DRAFT", to: "", subject: "Traction", body: "Hi Elena," },
        },
      ],
    };
    expect(lens(stateOn(previewOf(plan))).body).toEqual([
      "> Send (5s undo)",
      "  [x] Playbook: 1 lesson",
      "  [ ] Gmail draft",
    ]);
  });
});

describe("countdown", () => {
  const ACTIONS = ["-> TG opt-in -> @alexchen", "-> Notion: Elena <-> Alex (Pending)"];

  test.each([
    [5000, "SENDING IN 5s", "[##########]"],
    [4001, "SENDING IN 5s", "[#########-]"],
    [4000, "SENDING IN 4s", "[########--]"],
    [1, "SENDING IN 1s", "[#---------]"],
    [0, "SENDING IN 1s", "[----------]"],
  ])("%i ms left reads %s with %s", (remainingMs, title, bar) => {
    expect(lens(stateOn(countdownOf(INTRO_PLAN, remainingMs)))).toEqual({
      title,
      body: [bar, ...ACTIONS],
      hint: "ANY INPUT = CANCEL",
    });
  });

  test("lists only the enabled items", () => {
    expect(lens(stateOn(countdownOf(FOLLOW_UP, 2500))).body).toEqual([
      "[#####-----]",
      "-> TG msg -> @elena_tonx",
      "-> Cal hold Thu 11:00 (free)",
      "-> Cal hold Sun 03:05 (busy)",
    ]);
  });
});

const EVERY_SCREEN: Screen[] = [
  { kind: "radar", cursor: 0 },
  { kind: "intros", cursor: 1 },
  dossierOf(ELENA, 0),
  dossierOf(ALEX, 1),
  { kind: "listening", phase: "recording", transcript: "", returnTo: { kind: "radar", cursor: 0 } },
  {
    kind: "listening",
    phase: "thinking",
    transcript: "Elena from TonX",
    returnTo: { kind: "radar", cursor: 0 },
  },
  previewOf(INTRO_PLAN),
  previewOf(FOLLOW_UP, 4),
  countdownOf(INTRO_PLAN, 5000),
  countdownOf(INTRO_PLAN, 0),
  { kind: "scanning", returnTo: { kind: "radar", cursor: 2 } },
  researchingOf(SOURCES_STARTED),
  briefOf(FIXTURE_BRIEF, 0),
  briefOf(FIXTURE_BRIEF, 3),
  liveOf({ phase: "starting" }),
  liveOf({ cue: ASK_CUE, heard: THEM }),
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

test("very long names, touchpoints, and transcripts never exceed the line budget", () => {
  const long = (word: string) => Array.from({ length: 30 }, () => word).join(" ");
  const huge: ContactDossier = {
    ...ELENA,
    name: long("Maximiliana"),
    company: long("Conglomerate"),
    role: long("Director"),
    lastTouchpoint: long("touchpoint"),
    mutuals: Array.from({ length: 20 }, (_, i) => `mutual_handle_${i}`),
    hooks: [long("hook")],
    note: long("note"),
    touchpoints: Array.from({ length: 30 }, (_, i) => `${i} ${long("older")}`),
  };
  const radar = {
    ...RADAR,
    nextUp: { startsAtIso: RADAR.nextUp?.startsAtIso ?? "", dossier: huge },
    pendingIntros: Array.from({ length: 12 }, (_, i) => ({
      ...RADAR.pendingIntros[0],
      id: `intro-${i}`,
      personAName: long("Bartholomew"),
      personBName: "Alex Chen",
      context: long("context"),
      status: "PENDING_OPT_IN" as const,
      updatedAt: "2026-11-25T09:00:00.000Z",
    })),
  };
  const longPlan: ActionPlan = {
    ...INTRO_PLAN,
    items: Array.from({ length: 9 }, (_, i) => ({
      id: `item-${i}`,
      enabled: true,
      action: { kind: "TG_MESSAGE" as const, to: long("handle"), text: long("words") },
    })),
  };
  const screens: Screen[] = [
    previewOf(longPlan, 8),
    previewOf({ ...longPlan, items: longPlan.items.slice(0, 2) }),
    countdownOf(longPlan, 3000),
    { kind: "radar", cursor: 2 },
    { kind: "intros", cursor: 11 },
    dossierOf(huge, 0),
    dossierOf(huge, 2),
    {
      kind: "listening",
      phase: "thinking",
      transcript: long("transcript"),
      returnTo: dossierOf(huge),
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
  expect(
    render(stateOn({ kind: "intros", cursor: 11 }, { radar }))
      .texts[1]?.content.split("\n")
      .at(-1),
  ).toBe("> Bartholomew <-> Alex: context context context conte...");
});

describe("link status", () => {
  const radarScreen = { kind: "radar", cursor: 0 } as const;

  test("unpaired shows the pairing prompt with an empty hint", () => {
    expect(lens(stateOn(radarScreen, { link: "unpaired" }))).toEqual({
      title: "BACKCHANNEL",
      body: ["Not paired.", "Open Backchannel on your phone", "and enter your pairing code."],
      hint: "",
    });
  });

  test("unpaired hides any screen and any notice", () => {
    expect(lens(stateOn(dossierOf(ALEX), { link: "unpaired", notice: "Cancelled" }))).toEqual({
      title: "BACKCHANNEL",
      body: ["Not paired.", "Open Backchannel on your phone", "and enter your pairing code."],
      hint: "",
    });
  });

  test.each(["offline", "connecting"] as const)(
    "%s keeps the last radar and says it is reconnecting",
    (link) => {
      expect(lens(stateOn(radarScreen, { link }))).toEqual({
        title: "BACKCHANNEL - RADAR",
        body: [
          "NEXT (8m): ALEX CHEN - SEQUOIA",
          'Last TG Oct 12: "send traction"',
          "2 pending intros - 5 connected today",
          "> Open Alex dossier",
          "  Speak",
          "  Scan badge",
          "  Pending intros (2)",
        ],
        hint: "Offline. Reconnecting...",
      });
    },
  );

  test("offline on a dossier replaces its hint too", () => {
    expect(lens(stateOn(dossierOf(ALEX), { link: "offline" })).hint).toBe(
      "Offline. Reconnecting...",
    );
  });

  test("a notice wins over the offline hint", () => {
    expect(lens(stateOn(radarScreen, { link: "offline", notice: "Offline" })).hint).toBe("Offline");
  });

  test.each(["online", "fixture"] as const)("%s shows the usual hint", (link) => {
    expect(lens(stateOn(radarScreen, { link })).hint).toBe("Tap open  Hold speak  2xTap exit");
  });

  test("the unpaired and offline pages use the radar page's boxes", () => {
    const layout = (state: AppState) => {
      const page = render(state);
      return {
        captureId: page.captureId,
        boxes: page.texts.map(({ content: _, ...box }) => box),
      };
    };
    const radar = stateOn(radarScreen);
    expect(layout(stateOn(radarScreen, { link: "unpaired" }))).toEqual(layout(radar));
    expect(layout(stateOn(radarScreen, { link: "offline" }))).toEqual(layout(radar));
    expect(diffPage(render(radar), render(stateOn(radarScreen, { link: "unpaired" }))).kind).toBe(
      "upgrade",
    );
  });
});
