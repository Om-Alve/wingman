import {
  BRIEF_SLOTS,
  type Brief,
  type Cue,
  type Debrief,
  DISPLAY,
  fitsSlot,
  type IfAsked,
  LENS_BODY_LINES,
  LENS_LINE_CHARS,
  type LensSlot,
  lensAscii,
  lensCentred,
  lensWrap,
  type PlannedAction,
  type RadarSnapshot,
  type ResearchStep,
  wholeLine,
} from "@wingman/shared";
import type { PageSpec, TextBox } from "../display/page-spec";
import { type Coach, coachState, hearing } from "./coach";
import {
  type AppState,
  type BriefPage,
  type BriefScreen,
  briefPages,
  COUNTDOWN_MS,
  type CountdownScreen,
  canSend,
  type DebriefPage,
  type DebriefScreen,
  debriefPages,
  type HomeScreen,
  homeItemKey,
  homeItemLabel,
  homeItems,
  type ListeningScreen,
  type LiveScreen,
  type PreviewRow,
  type PreviewScreen,
  previewRows,
  type RecentScreen,
  type ResearchEntry,
  type ResearchingScreen,
  relativeDay,
  talkLabel,
} from "./state";
import { fitBody, fitLine, fitLines, fitTail } from "./text";

type Layout = Omit<TextBox, "content">;

// Lines are 27 px apart: one line each for title and hint, LENS_BODY_LINES for the body. The title and
// the hint are drawn dimmer than the body, so what to say or read is the brightest thing on the
// lens and the labels around it recede. Level 4 is the brightest of 0 to 4.
const TITLE_BOX: Layout = {
  id: 1,
  name: "title",
  x: 0,
  y: 0,
  width: DISPLAY.width,
  height: 36,
  brightness: 3,
};
const BODY_BOX: Layout = {
  id: 2,
  name: "body",
  x: 0,
  y: 40,
  width: DISPLAY.width,
  height: 192,
};
const HINT_BOX: Layout = {
  id: 3,
  name: "hint",
  x: 0,
  y: 252,
  width: DISPLAY.width,
  height: 36,
  brightness: 2,
};

// The screens under the product's name centre their title and hint. Every other screen keeps them
// at the left edge, where the lines being read start.
type Content = { title: string; body: string[]; hint: string; centred?: true };

const MINUTE_MS = 60_000;

const selectable = (label: string, selected: boolean) => `${selected ? "> " : "  "}${label}`;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function untilLabel(nowMs: number, startsAtIso: string): string {
  const minutes = Math.round((Date.parse(startsAtIso) - nowMs) / MINUTE_MS);
  return minutes <= 0 ? "now" : `${minutes}m`;
}

function nextUpLine(nowMs: number, next: NonNullable<RadarSnapshot["nextUp"]>): string {
  const { name, company } = next.dossier;
  const who = company === "" ? name : `${name} - ${company}`;
  return `Next (${untilLabel(nowMs, next.startsAtIso)}): ${who}`;
}

// At rest the wearer has two actions. Scroll is named only when something waits, and there it
// takes the place of the exit: double tap goes back or exits on every screen, and the hint names
// it again as soon as the cursor is on a line.
const HOME_HINTS = {
  rest: "Hold speak  Tap live  2xTap exit",
  waiting: "Hold speak  Tap live  Scroll choose",
  chosen: "Tap open  Scroll up to return  2xTap exit",
} as const;

// A resting screen, not a menu: the meeting coming up and what waits for the wearer, as plain
// lines. The cursor is there only once the wearer has scrolled to a line.
function homeContent(state: AppState, screen: HomeScreen): Content {
  const { nextUp } = state.radar;
  const items = homeItems(state);
  const chosen = items.some((item) => homeItemKey(item) === screen.cursor);
  const lines = items.map((item) => {
    const label = homeItemLabel(item);
    return chosen ? selectable(label, homeItemKey(item) === screen.cursor) : label;
  });
  return {
    title: "Wingman",
    body: [...(nextUp === null ? [] : [nextUpLine(state.nowMs, nextUp)]), ...lines],
    hint: chosen ? HOME_HINTS.chosen : items.length > 0 ? HOME_HINTS.waiting : HOME_HINTS.rest,
    centred: true,
  };
}

function recentContent(state: AppState, screen: RecentScreen): Content {
  const { recent } = state.radar;
  const lines = recent.map((talk, index) =>
    selectable(
      `${talkLabel(talk)}  ${relativeDay(talk.atIso, state.nowMs)}`,
      index === screen.cursor,
    ),
  );
  const start = Math.max(0, screen.cursor - LENS_BODY_LINES + 1);
  return {
    title: `Recent talks (${recent.length})`,
    body: lines.length === 0 ? ["No talks yet"] : lines.slice(start, start + LENS_BODY_LINES),
    hint: "Scroll talks  2xTap back",
  };
}

function listeningContent(screen: ListeningScreen): Content {
  const recording = screen.phase === "recording";
  const empty = recording ? "Speak now" : "One moment";
  return {
    title: recording ? "Listening" : "Thinking",
    body: screen.transcript.trim() === "" ? [empty] : lensWrap(screen.transcript),
    hint: recording ? "Tap stop  2xTap cancel" : "2xTap cancel",
  };
}

const STEP_LABELS: Record<ResearchStep, string> = {
  profile: "Your profile",
  playbook: "Your playbook",
  people: "LinkedIn",
  posts: "Recent posts",
  web: "Web",
  x: "X",
  writing: "Writing brief",
};

function researchLine({ step, status, detail }: ResearchEntry): string {
  const shown = status === "started" ? "..." : detail === "" ? status : detail;
  return `${STEP_LABELS[step]}: ${shown}`;
}

function researchingContent(screen: ResearchingScreen): Content {
  const writing = screen.steps.filter((entry) => entry.step === "writing");
  const sources = screen.steps.filter((entry) => entry.step !== "writing");
  return {
    title: "Researching",
    body: [...sources.slice(0, LENS_BODY_LINES - writing.length), ...writing].map(researchLine),
    hint: "2xTap cancel",
  };
}

const ITEM_LINES = 2;
const BULLET = "- ";

// The mark in front of the first line, and the later lines indented past it.
const behindMark = (lines: readonly string[], mark: string): string[] =>
  lines.map((line, index) => `${index === 0 ? mark : " ".repeat(mark.length)}${line}`);

function bullet(text: string, mark: string, maxLines: number): string[] {
  const width = LENS_LINE_CHARS - mark.length;
  return behindMark(fitLines(lensWrap(text, width), maxLines, width), mark);
}

// Each item whole while it fits. The first that does not is cut to the lines left, on a word
// boundary, and the items after it are left out.
function stackBullets(texts: readonly string[], budget: number, mark = BULLET): string[] {
  const lines: string[] = [];
  for (const text of texts) {
    const left = budget - lines.length;
    if (left <= 0) break;
    lines.push(...bullet(text, mark, left));
  }
  return lines;
}

const bulletLines = (texts: readonly string[], mark = BULLET): number =>
  texts.reduce((total, text) => total + lensWrap(text, LENS_LINE_CHARS - mark.length).length, 0);

// Hands out lines one at a time to each block that still wants one, so blocks share fairly.
function allot(sizes: readonly number[], budget: number): number[] {
  const given = sizes.map(() => 0);
  let left = budget;
  let handed = true;
  while (left > 0 && handed) {
    handed = false;
    for (const [index, size] of sizes.entries()) {
      const has = given[index] ?? 0;
      if (left > 0 && has < size) {
        given[index] = has + 1;
        left -= 1;
        handed = true;
      }
    }
  }
  return given;
}

// A brief is read in the seconds before walking over, and a line that stops short costs more
// than a line that is not there. So every line of a brief is an item the lens shows whole or
// leaves out, and nothing on a brief page ends in an ellipsis.
const slotted = (text: string, { mark }: LensSlot): string[] =>
  behindMark(lensWrap(text, LENS_LINE_CHARS - mark.length), mark);

// The items that fit the lines left, in order. One that does not fit is left out, never cut.
function wholeItems(items: readonly string[][], budget: number): string[][] {
  const kept: string[][] = [];
  let left = budget;
  for (const item of items) {
    if (item.length === 0 || item.length > left) continue;
    kept.push(item);
    left -= item.length;
  }
  return kept;
}

// A title over the items that fit under it, and nothing when none does.
function titled(title: string, items: readonly string[][], budget: number): string[] {
  const shown = wholeItems(items, budget - 1).flat();
  return shown.length === 0 ? [] : [title, ...shown];
}

// Who the person is, what their company does, and what the wearer wants come first. The relay
// does not write the goal, so the lens is where it is held to its slot.
function whoPage(brief: Brief): string[] {
  const { headline, companyLine = "" } = brief.person;
  const goal = wholeLine(brief.goal, (line) => fitsSlot(line, BRIEF_SLOTS.goal));
  const head = wholeItems(
    [
      slotted(headline, BRIEF_SLOTS.headline),
      slotted(companyLine, BRIEF_SLOTS.companyLine),
      slotted(goal, BRIEF_SLOTS.goal),
    ],
    LENS_BODY_LINES,
  ).flat();
  const beliefs = (brief.beliefs ?? []).map((line) => slotted(line, BRIEF_SLOTS.belief));
  return [...head, ...titled("Beliefs", beliefs, LENS_BODY_LINES - head.length)];
}

function recentPage(brief: Brief): string[] {
  const items = [
    ...brief.hooks.map(({ text }) => slotted(text, BRIEF_SLOTS.hook)),
    ...brief.history.map((line) => slotted(line, BRIEF_SLOTS.history)),
  ];
  return ["Recent", ...wholeItems(items, LENS_BODY_LINES - 1).flat()];
}

function anglePage(brief: Brief): string[] {
  const items = brief.angle.map((line) => slotted(line, BRIEF_SLOTS.angle));
  return ["Your angle", ...wholeItems(items, LENS_BODY_LINES - 1).flat()];
}

// A blank line sets the ask apart when the page has a line to spare.
function sayPage(brief: Brief): string[] {
  const blocks = wholeItems(
    [
      ["Open with", ...slotted(brief.opener, BRIEF_SLOTS.opener)],
      ...(brief.ask === "" ? [] : [["Ask", ...slotted(brief.ask, BRIEF_SLOTS.ask)]]),
    ],
    LENS_BODY_LINES,
  );
  const gap = blocks.flat().length + blocks.length - 1 <= LENS_BODY_LINES ? [""] : [];
  return blocks.flatMap((block, index) => (index === 0 ? block : [...gap, ...block]));
}

function watchPage(brief: Brief): string[] {
  const blocks = [
    { title: "Avoid", items: brief.avoid.map((line) => slotted(line, BRIEF_SLOTS.avoid)) },
    {
      title: "From your playbook",
      items: brief.lessons.map((line) => slotted(line, BRIEF_SLOTS.lesson)),
    },
  ];
  const shares = allot(
    blocks.map(({ items }) => (items.length === 0 ? 0 : 1 + items.flat().length)),
    LENS_BODY_LINES - 1,
  );
  return [
    ...blocks.flatMap(({ title, items }, index) => titled(title, items, shares[index] ?? 0)),
    `Research: ${brief.coverage}, ${plural(brief.sources.length, "source")}`,
  ];
}

// The limits on a prepared answer keep the question to one line and the answer to two, so two
// items and the blank line between them fill the body.
function ifAskedPage(items: readonly IfAsked[]): string[] {
  return wholeItems(
    items.map(({ question, answer }, index) => [
      ...(index === 0 ? [] : [""]),
      `Q: ${question}`,
      ...lensWrap(answer),
    ]),
    LENS_BODY_LINES,
  ).flat();
}

function briefPageBody(brief: Brief, page: BriefPage): string[] {
  switch (page.kind) {
    case "who":
      return whoPage(brief);
    case "recent":
      return recentPage(brief);
    case "angle":
      return anglePage(brief);
    case "say":
      return sayPage(brief);
    case "if_asked":
      return ifAskedPage(page.items);
    case "watch":
      return watchPage(brief);
  }
}

// The body has no room for a heading above two prepared answers, so the title carries it.
function briefTitle(brief: Brief, page: number): string {
  const pages = briefPages(brief);
  const marker = ` ${page + 1}/${pages.length}`;
  const { name, company } = brief.person;
  const who = company === "" ? name : `${name} - ${company}`;
  const head = pages[page]?.kind === "if_asked" ? `If asked - ${who}` : who;
  return `${fitLine(head, LENS_LINE_CHARS - marker.length)}${marker}`;
}

function briefPage(brief: Brief, page: number): string[] {
  const shown = briefPages(brief)[page];
  return shown === undefined ? [] : briefPageBody(brief, shown);
}

function briefContent(screen: BriefScreen): Content {
  const { brief, page } = screen;
  return {
    title: briefTitle(brief, page),
    body: briefPage(brief, page),
    hint: "Tap live  Scroll pages  Hold speak  2xTap back",
  };
}

const CUE_TITLES: Record<Cue["kind"], string> = {
  say: "Say this",
  ask: "Ask this",
  fact: "Use this",
  steer: "Steer",
};
const CARD_LINES = 4;
const STEP_LINES = 3;
const HEARING = "Hearing: ";
// One quiet character, so a card being read is not wiped to say the coach is working.
const THINKING_MARK = " ~";

const marked = (title: string, thinking: boolean): string =>
  thinking ? `${title}${THINKING_MARK}` : title;

function coachTitle(screen: LiveScreen, coach: Coach): string {
  switch (coach.kind) {
    case "listening":
      return screen.brief === null ? "Listening" : `Listening - ${screen.brief.person.name}`;
    case "analyzing":
      return "Analyzing...";
    case "suggestion":
      return marked(CUE_TITLES[coach.cue.kind], coach.thinking);
    case "suggestion_earlier":
      return marked(`${CUE_TITLES[coach.cue.kind]} (earlier)`, coach.thinking);
    case "recover":
      return marked("Recover - say this", coach.thinking);
  }
}

// Words streaming past a card pull the eye off the other person, so the words being heard show
// only while there is no card to read. The newest stay in view, so a long turn loses its start.
// The title already says the coach is listening, so the bar is otherwise empty.
function hearingBar(screen: LiveScreen, coach: Coach, nowMs: number): string {
  if (screen.phase === "starting") return "Starting...";
  if (screen.phase === "ending") return "Ending...";
  if (coach.kind !== "listening" && coach.kind !== "analyzing") return "";
  const words = hearing(screen.heard, nowMs);
  return words === null ? "" : `${HEARING}${fitTail(words, LENS_LINE_CHARS - HEARING.length)}`;
}

// With no card to read, the lens holds the brief's next step: the opener until the wearer has
// spoken, since an introduction comes before any ask, then the ask.
function nextStep({ brief, wearerSpoke }: LiveScreen): string | null {
  if (brief === null) return null;
  if (!wearerSpoke && brief.opener !== "") return `Open with: ${brief.opener}`;
  return brief.ask === "" ? null : `Your ask: ${brief.ask}`;
}

function coachCard(screen: LiveScreen, coach: Coach): string[] {
  switch (coach.kind) {
    // The title says the coach is thinking, so the card keeps the next step until a cue lands.
    case "listening":
    case "analyzing": {
      const next = nextStep(screen);
      return next === null ? [] : fitLines(lensWrap(next), STEP_LINES);
    }
    case "suggestion":
    case "suggestion_earlier":
    case "recover":
      return fitLines(lensWrap(coach.cue.text), CARD_LINES);
  }
}

function reLine(coach: Coach): string {
  switch (coach.kind) {
    case "suggestion":
    case "suggestion_earlier":
    case "recover":
      return coach.re === null ? "" : `Re: ${coach.re}`;
    case "listening":
    case "analyzing":
      return "";
  }
}

// Fixed slots, so the eye does not hunt: the bar, a blank line, the card, and what it answers.
function coachBody(screen: LiveScreen, coach: Coach, nowMs: number): string[] {
  const card = coachCard(screen, coach);
  const slots = [
    hearingBar(screen, coach, nowMs),
    "",
    ...card,
    ...Array.from({ length: CARD_LINES - card.length }, () => ""),
    reLine(coach),
  ];
  while (slots.at(-1) === "") slots.pop();
  return slots;
}

// Whole minutes only, so the title does not redraw every second.
function briefViewTitle(nowMs: number, startedAtMs: number, brief: Brief): string {
  const minutes = Math.floor((nowMs - startedAtMs) / MINUTE_MS);
  const marker = minutes >= 1 ? ` ${minutes}m` : "";
  const head = `Live - ${brief.person.name}`;
  return `${fitLine(head, LENS_LINE_CHARS - marker.length)}${marker}`;
}

// Cues come on their own, so the hint names no gesture for one. Without a brief there is
// nothing to scroll to.
function liveHint(screen: LiveScreen): string {
  if (screen.phase === "ending") return "2xTap leave";
  if (screen.brief === null) return "2xTap end";
  return screen.view.kind === "cue" ? "Scroll brief  2xTap end" : "Scroll up to return  2xTap end";
}

function liveContent(nowMs: number, screen: LiveScreen): Content {
  const { brief, view } = screen;
  if (view.kind === "brief" && brief !== null) {
    return {
      title: briefViewTitle(nowMs, screen.startedAtMs, brief),
      body: briefPage(brief, view.page),
      hint: liveHint(screen),
    };
  }
  const coach = coachState(screen, nowMs);
  return {
    title: coachTitle(screen, coach),
    body: coachBody(screen, coach, nowMs),
    hint: liveHint(screen),
  };
}

const WRAPPING: Content = {
  title: "Wrapping up",
  body: ["Writing your debrief..."],
  hint: "2xTap skip",
};

// The recap and the next step are what the wearer reads first, so they get a page of their own.
const RECAP_LINES = 4;
const NEXT_LINES = 3;
const WENT_WELL = "+ ";

function summaryPage(debrief: Debrief): string[] {
  const recap = fitLines(lensWrap(debrief.recap), RECAP_LINES);
  const next =
    debrief.nextStep === "" ? [] : fitLines(lensWrap(`Next: ${debrief.nextStep}`), NEXT_LINES);
  const blank = next.length > 0 && recap.length + next.length < LENS_BODY_LINES ? [""] : [];
  return [...recap, ...blank, ...next];
}

function notesPage(debrief: Debrief): string[] {
  const sections = [
    { title: "Went well", texts: debrief.wentWell, mark: WENT_WELL },
    { title: "Do differently", texts: debrief.improve, mark: BULLET },
  ].filter((section) => section.texts.length > 0);
  const shares = allot(
    sections.map(({ texts, mark }) => 1 + bulletLines(texts, mark)),
    LENS_BODY_LINES,
  );
  return sections.flatMap(({ title, texts, mark }, index) => [
    title,
    ...stackBullets(texts, (shares[index] ?? 1) - 1, mark),
  ]);
}

function promisedPage(debrief: Debrief): string[] {
  const owners = { me: "Me", them: "Them" } as const;
  return [
    "Promised",
    ...debrief.commitments.flatMap(({ owner, text }) =>
      fitLines(lensWrap(`${owners[owner]}: ${text}`), ITEM_LINES),
    ),
  ];
}

function playbookPage(debrief: Debrief): string[] {
  return ["For your playbook", ...stackBullets(debrief.lessons, LENS_BODY_LINES - 1)];
}

const DEBRIEF_PAGE_BODIES: Record<DebriefPage, (debrief: Debrief) => string[]> = {
  summary: summaryPage,
  notes: notesPage,
  promised: promisedPage,
  playbook: playbookPage,
};

function debriefContent(screen: DebriefScreen): Content {
  const { debrief, page } = screen;
  const pages = debriefPages(debrief);
  const shown = pages[page];
  const marker = pages.length > 1 ? ` ${page + 1}/${pages.length}` : "";
  return {
    title: `Debrief - ${debrief.outcome}${marker}`,
    body: shown === undefined ? [] : fitLines(DEBRIEF_PAGE_BODIES[shown](debrief), LENS_BODY_LINES),
    hint: "Tap save  Scroll more  2xTap back",
  };
}

type ActionKind = PlannedAction["kind"];
type ActionOf<K extends ActionKind> = Extract<PlannedAction, { kind: K }>;

const ACTION_LABELS: { [K in ActionKind]: (action: ActionOf<K>) => string } = {
  NOTION_SAVE_CONVERSATION: () => "Save conversation",
  NOTION_UPDATE_PERSON: (action) => `Notion: update ${action.name}`,
  NOTION_ADD_LESSONS: ({ lessons }) =>
    `Playbook: ${lessons.length} ${lessons.length === 1 ? "lesson" : "lessons"}`,
  TELEGRAM_SEND_DEBRIEF: () => "Telegram: send debrief",
};

function actionLabel<K extends ActionKind>(action: ActionOf<K>): string {
  const label: (action: ActionOf<K>) => string = ACTION_LABELS[action.kind];
  return label(action);
}

function previewRowLabel(row: PreviewRow): string {
  switch (row.kind) {
    case "send":
      return "Send (5s undo)";
    case "item":
      return `${row.item.enabled ? "[x]" : "[ ]"} ${actionLabel(row.item.action)}`;
  }
}

function previewContent(screen: PreviewScreen): Content {
  const rows = previewRows(screen.plan).map((row, index) =>
    selectable(previewRowLabel(row), index === screen.cursor),
  );
  const start = Math.max(0, screen.cursor - LENS_BODY_LINES + 1);
  return {
    title: "Debrief - save?",
    body: rows.slice(start, start + LENS_BODY_LINES),
    hint: "Tap select  Hold 2s send  2xTap cancel",
  };
}

const BAR_CELLS = 10;

function countdownContent(nowMs: number, screen: CountdownScreen): Content {
  const remainingMs = Math.max(0, screen.endsAtMs - nowMs);
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  const filled = Math.ceil((remainingMs * BAR_CELLS) / COUNTDOWN_MS);
  const bar = `[${"#".repeat(filled)}${"-".repeat(BAR_CELLS - filled)}]`;
  const actions = screen.plan.items
    .filter((item) => item.enabled)
    .map((item) => `-> ${actionLabel(item.action)}`);
  return { title: `Sending in ${seconds}s`, body: [bar, ...actions], hint: "Touch to cancel" };
}

const UNPAIRED: Content = {
  title: "Wingman",
  body: [
    "Not set up yet.",
    "On your phone, open Wingman in the Even app and",
    "tap Get started.",
    "",
    "Or tap to try a sample conversation first.",
  ],
  hint: "Tap sample  2xTap exit",
  centred: true,
};

const OFFLINE_HINT = "Offline. Reconnecting...";

function screenContent(state: AppState): Content {
  const { screen } = state;
  switch (screen.kind) {
    case "home":
      return homeContent(state, screen);
    case "recent":
      return recentContent(state, screen);
    case "brief":
      return briefContent(screen);
    case "listening":
      return listeningContent(screen);
    case "researching":
      return researchingContent(screen);
    case "preview":
      return previewContent(screen);
    case "countdown":
      return countdownContent(state.nowMs, screen);
    case "live":
      return liveContent(state.nowMs, screen);
    case "wrapping":
      return WRAPPING;
    case "debrief":
      return debriefContent(screen);
  }
}

function contentFor(state: AppState): Content {
  if (state.link === "unpaired") return UNPAIRED;
  const content = screenContent(state);
  const hint = canSend(state.link) ? content.hint : OFFLINE_HINT;
  return { ...content, hint: state.notice ?? hint };
}

// Every string reaches the lens here, relay text included, so this is where it becomes ASCII.
// lensWrap() does the same first, so lines are measured as they will be drawn.
export function render(state: AppState): PageSpec {
  const content = contentFor(state);
  const placed = (line: string) => (content.centred ? lensCentred(line, DISPLAY.width) : line);
  return {
    captureId: BODY_BOX.id,
    texts: [
      { ...TITLE_BOX, content: placed(fitLine(lensAscii(content.title))) },
      { ...BODY_BOX, content: fitBody(content.body.map(lensAscii)) },
      { ...HINT_BOX, content: placed(fitLine(lensAscii(content.hint))) },
    ],
  };
}
