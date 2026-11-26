import { type ActionPlan, type ContactDossier, togglePlanItem } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { diffPage } from "../display/page-spec";
import { render } from "./render";
import type { AppState, BaseScreen, CountdownScreen, PreviewScreen, Screen } from "./state";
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
