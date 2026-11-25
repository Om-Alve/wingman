import type { ContactDossier } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { diffPage } from "../display/page-spec";
import { render } from "./render";
import type { AppState, BaseScreen, Screen } from "./state";
import { ALEX, ELENA, NO_MEETING, NOW_MS, RADAR, stateOn } from "./test-fixtures";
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
        "",
        "> Open Alex dossier",
        "  Speak",
        "  Pending intros (2)",
      ],
      hint: "Tap open  Hold speak  2xTap exit",
    });
  });

  test("without a next meeting the first two lines collapse into one", () => {
    expect(lens(stateOn({ kind: "radar", cursor: 1 }, { radar: NO_MEETING })).body).toEqual([
      "No meeting coming up",
      "2 pending intros - 5 connected today",
      "",
      "  Speak",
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
  const screens: Screen[] = [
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
