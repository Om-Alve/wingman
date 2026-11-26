import {
  type ActionPlan,
  type Brief,
  type ContactDossier,
  type ContactSource,
  type Cue,
  type Debrief,
  DISPLAY,
  type PlannedAction,
  type RadarSnapshot,
  type ResearchStep,
} from "@backchannel/shared";
import type { PageSpec, TextBox } from "../display/page-spec";
import {
  type AppState,
  BRIEF_PAGES,
  type BriefScreen,
  COUNTDOWN_MS,
  type CountdownScreen,
  canSend,
  type DebriefPage,
  type DebriefScreen,
  type DossierScreen,
  debriefPages,
  dossierPageCount,
  firstName,
  type IntrosScreen,
  type ListeningScreen,
  type LiveScreen,
  type PreviewRow,
  type PreviewScreen,
  previewRows,
  type RadarScreen,
  type ResearchEntry,
  type ResearchingScreen,
  radarItemLabel,
  radarMenu,
} from "./state";
import { BODY_LINES, fitBody, fitLine, fitLines, LINE_CHARS, lensAscii, wrap } from "./text";

type Layout = Omit<TextBox, "content">;

// Lines are 27 px apart: one line each for title and hint, BODY_LINES for the body.
const TITLE_BOX: Layout = {
  id: 1,
  name: "title",
  x: 0,
  y: 0,
  width: DISPLAY.width,
  height: 36,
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
};

type Content = { title: string; body: string[]; hint: string };

const MINUTE_MS = 60_000;

const SOURCE_TAGS: Record<ContactSource, string> = {
  telegram: "TG",
  notion: "CRM",
  gmail: "MAIL",
  calendar: "CAL",
};

const selectable = (label: string, selected: boolean) => `${selected ? "> " : "  "}${label}`;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function untilLabel(nowMs: number, startsAtIso: string): string {
  const minutes = Math.round((Date.parse(startsAtIso) - nowMs) / MINUTE_MS);
  return minutes <= 0 ? "now" : `${minutes}m`;
}

function nextUpLines(nowMs: number, next: RadarSnapshot["nextUp"]): string[] {
  if (next === null) return ["No meeting coming up"];
  const who = `${next.dossier.name} - ${next.dossier.company}`.toUpperCase();
  return [
    `NEXT (${untilLabel(nowMs, next.startsAtIso)}): ${who}`,
    `Last ${next.dossier.lastTouchpoint}`,
  ];
}

function radarContent(state: AppState, screen: RadarScreen): Content {
  const { radar } = state;
  const nextLines = nextUpLines(state.nowMs, radar.nextUp);
  const status = `${plural(radar.pendingIntros.length, "pending intro")} - ${radar.connectedToday} connected today`;
  const menu = radarMenu(radar).map((item, index) =>
    selectable(radarItemLabel(item), index === screen.cursor),
  );
  return {
    title: "BACKCHANNEL - RADAR",
    body: [...nextLines, status, ...menu],
    hint: "Tap open  Hold speak  2xTap exit",
  };
}

function introsContent(state: AppState, screen: IntrosScreen): Content {
  const intros = state.radar.pendingIntros;
  const lines = intros.map((intro, index) =>
    selectable(
      `${firstName(intro.personAName)} <-> ${firstName(intro.personBName)}: ${intro.context}`,
      index === screen.cursor,
    ),
  );
  const start = Math.max(0, screen.cursor - BODY_LINES + 1);
  return {
    title: `PENDING INTROS (${intros.length})`,
    body: lines.length === 0 ? ["No pending intros"] : lines.slice(start, start + BODY_LINES),
    hint: "2xTap back",
  };
}

function dossierTitle(dossier: ContactDossier): string {
  const tags = [...new Set(dossier.sources.map((source) => SOURCE_TAGS[source]))];
  const tag = tags.length === 0 ? "" : ` [${tags.join(" ")}]`;
  const role = dossier.role ? ` (${dossier.role})` : "";
  const head = `${dossier.name.toUpperCase()} - ${dossier.company.toUpperCase()}${role}`;
  return `${fitLine(head, LINE_CHARS - tag.length)}${tag}`;
}

function dossierSummary(dossier: ContactDossier): string[] {
  const mutuals =
    dossier.mutuals.length === 0
      ? []
      : [`Mutual: ${dossier.mutuals.map((handle) => `@${handle}`).join(", ")}`];
  const connections = [...mutuals, ...dossier.hooks.slice(0, 1)].join(" | ");
  return [
    `Last ${dossier.lastTouchpoint}`,
    ...(connections === "" ? [] : [connections]),
    ...(dossier.note ? [`Note: ${dossier.note}`] : []),
  ];
}

function dossierContent(screen: DossierScreen): Content {
  const { dossier, page } = screen;
  const pages = dossierPageCount(dossier);
  const body =
    page === 0
      ? dossierSummary(dossier)
      : dossier.touchpoints.slice((page - 1) * BODY_LINES, page * BODY_LINES);
  return {
    title: dossierTitle(dossier),
    body,
    hint:
      pages > 1
        ? `Tap speak  Scroll older  2xTap back  ${page + 1}/${pages}`
        : "Tap speak  2xTap back",
  };
}

function listeningContent(screen: ListeningScreen): Content {
  const recording = screen.phase === "recording";
  const empty = recording ? "Speak now" : "One moment";
  return {
    title: recording ? "LISTENING" : "THINKING",
    body: screen.transcript.trim() === "" ? [empty] : wrap(screen.transcript),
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
    title: "RESEARCHING",
    body: [...sources.slice(0, BODY_LINES - writing.length), ...writing].map(researchLine),
    hint: "2xTap cancel",
  };
}

// Caps keep one long field from pushing every later field off its page.
const HEADLINE_LINES = 2;
const GOAL_LINES = 2;
const ITEM_LINES = 2;
const OPENER_MIN_LINES = 3;
const BULLET = "- ";

function bullet(text: string, mark = BULLET, maxLines = ITEM_LINES): string[] {
  const width = LINE_CHARS - mark.length;
  return fitLines(wrap(text, width), maxLines, width).map(
    (line, index) => `${index === 0 ? mark : " ".repeat(mark.length)}${line}`,
  );
}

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

// A hook too long for its lines loses words from its text, not its source, so the wearer can
// still tell where it came from.
function sourcedHook({ text, source }: Brief["hooks"][number]): string {
  const label = ` (${source})`;
  const fits = (candidate: string) =>
    wrap(`${candidate}${label}`, LINE_CHARS - BULLET.length).length <= ITEM_LINES;
  if (fits(text)) return `${text}${label}`;
  const words = lensAscii(text).trim().split(/\s+/);
  for (let kept = words.length - 1; kept > 0; kept--) {
    const cut = `${words
      .slice(0, kept)
      .join(" ")
      .replace(/[,;:.-]+$/, "")}...`;
    if (fits(cut)) return `${cut}${label}`;
  }
  return `${text}${label}`;
}

function whoPage(brief: Brief): string[] {
  const head = [
    ...fitLines(wrap(brief.person.headline), HEADLINE_LINES),
    ...(brief.goal === "" ? [] : fitLines(wrap(`Goal: ${brief.goal}`), GOAL_LINES)),
  ];
  const hooks = brief.hooks.flatMap((hook) => bullet(sourcedHook(hook)));
  const history = brief.history.flatMap((line) => fitLines(wrap(`Before: ${line}`), ITEM_LINES));
  return [...head, ...fitLines([...hooks, ...history], BODY_LINES - head.length)];
}

// The angle is the page's only block, so its lines share the whole body instead of two each.
function anglePage(brief: Brief): string[] {
  const sizes = brief.angle.map((line) => wrap(line, LINE_CHARS - BULLET.length).length);
  const shares = allot(sizes, BODY_LINES - 1);
  return [
    "YOUR ANGLE",
    ...brief.angle.flatMap((line, index) => bullet(line, BULLET, shares[index] ?? 0)),
  ];
}

function sayPage(brief: Brief): string[] {
  const opener = wrap(brief.opener);
  if (brief.ask === "") return ["OPEN WITH", ...fitLines(opener, BODY_LINES - 1)];
  const ask = wrap(brief.ask);
  const askLines = Math.min(ask.length, BODY_LINES - 2 - Math.min(opener.length, OPENER_MIN_LINES));
  const openerLines = Math.min(opener.length, BODY_LINES - 2 - askLines);
  const blank = openerLines + askLines + 3 <= BODY_LINES ? [""] : [];
  return [
    "OPEN WITH",
    ...fitLines(opener, openerLines),
    ...blank,
    "ASK",
    ...fitLines(ask, askLines),
  ];
}

function watchPage(brief: Brief): string[] {
  const blocks = [
    brief.avoid.length === 0 ? [] : ["AVOID", ...brief.avoid.flatMap((line) => bullet(line))],
    brief.lessons.length === 0
      ? []
      : ["FROM YOUR PLAYBOOK", ...brief.lessons.flatMap((line) => bullet(line))],
  ];
  const shares = allot(
    blocks.map((block) => block.length),
    BODY_LINES - 1,
  );
  return [
    ...blocks.flatMap((block, index) => fitLines(block, shares[index] ?? 0)),
    `Research: ${brief.coverage}, ${plural(brief.sources.length, "source")}`,
  ];
}

const BRIEF_PAGE_BODIES = [whoPage, anglePage, sayPage, watchPage] as const satisfies {
  length: typeof BRIEF_PAGES;
};

function briefTitle(brief: Brief, page: number): string {
  const marker = ` ${page + 1}/${BRIEF_PAGES}`;
  const { name, company } = brief.person;
  const head = (company === "" ? name : `${name} - ${company}`).toUpperCase();
  return `${fitLine(head, LINE_CHARS - marker.length)}${marker}`;
}

const briefPage = (brief: Brief, page: number): string[] =>
  fitLines(BRIEF_PAGE_BODIES[page]?.(brief) ?? [], BODY_LINES);

function briefContent(screen: BriefScreen): Content {
  const { brief, page } = screen;
  return {
    title: briefTitle(brief, page),
    body: briefPage(brief, page),
    hint: "Tap live  Scroll pages  Hold speak  2xTap back",
  };
}

const CUE_LABELS: Record<Cue["kind"], string> = {
  say: "SAY",
  ask: "ASK",
  fact: "FACT",
  steer: "STEER",
};
const CUE_LINES = 4;
const HEARD_LINES = 2;

// Whole minutes only, so the title does not redraw every second.
function liveTitle(nowMs: number, screen: LiveScreen): string {
  const minutes = Math.floor((nowMs - screen.startedAtMs) / MINUTE_MS);
  const marker = minutes >= 1 ? ` ${minutes}m` : "";
  const head = screen.brief === null ? "LIVE" : `LIVE - ${screen.brief.person.name.toUpperCase()}`;
  return `${fitLine(head, LINE_CHARS - marker.length)}${marker}`;
}

// A pending request replaces the cue it asks to replace, so the tap shows at once.
function liveTop(screen: LiveScreen): string[] {
  if (screen.phase === "ending") return ["Ending..."];
  if (screen.cueRequestedAtMs !== null) return ["Thinking..."];
  if (screen.cue !== null) {
    return [CUE_LABELS[screen.cue.kind], ...fitLines(wrap(screen.cue.text), CUE_LINES)];
  }
  return [screen.phase === "starting" ? "Starting..." : "Listening..."];
}

function liveCueBody(screen: LiveScreen): string[] {
  const top = liveTop(screen);
  if (screen.heard === null) return top;
  const heard = fitLines(wrap(`Them: ${screen.heard.text}`), HEARD_LINES);
  const blank = top.length + heard.length < BODY_LINES ? [""] : [];
  return [...top, ...blank, ...heard];
}

function liveHint(screen: LiveScreen): string {
  if (screen.phase === "ending") return "2xTap leave";
  return screen.view.kind === "cue"
    ? "Tap cue  Scroll brief  2xTap end"
    : "Scroll up for cue  2xTap end";
}

function liveContent(nowMs: number, screen: LiveScreen): Content {
  const { brief, view } = screen;
  return {
    title: liveTitle(nowMs, screen),
    body:
      view.kind === "brief" && brief !== null ? briefPage(brief, view.page) : liveCueBody(screen),
    hint: liveHint(screen),
  };
}

const WRAPPING: Content = {
  title: "WRAPPING UP",
  body: ["Writing your debrief..."],
  hint: "2xTap skip",
};

const RECAP_LINES = 2;
const WENT_WELL = "+ ";

function summaryPage(debrief: Debrief): string[] {
  const [wentWell] = debrief.wentWell;
  const [improve] = debrief.improve;
  const recap = fitLines(wrap(debrief.recap), RECAP_LINES);
  const blocks = [
    wentWell === undefined ? [] : bullet(wentWell, WENT_WELL),
    improve === undefined ? [] : bullet(improve),
    debrief.nextStep === "" ? [] : fitLines(wrap(`Next: ${debrief.nextStep}`), ITEM_LINES),
  ];
  const shares = allot(
    blocks.map((block) => block.length),
    BODY_LINES - recap.length,
  );
  return [...recap, ...blocks.flatMap((block, index) => fitLines(block, shares[index] ?? 0))];
}

function promisedPage(debrief: Debrief): string[] {
  const owners = { me: "Me", them: "Them" } as const;
  return [
    "PROMISED",
    ...debrief.commitments.flatMap(({ owner, text }) =>
      fitLines(wrap(`${owners[owner]}: ${text}`), ITEM_LINES),
    ),
  ];
}

function playbookPage(debrief: Debrief): string[] {
  return [
    "FOR YOUR PLAYBOOK",
    ...debrief.lessons.flatMap((lesson) => bullet(lesson)),
    ...debrief.wentWell.slice(1).flatMap((line) => bullet(line, WENT_WELL)),
    ...debrief.improve.slice(1).flatMap((line) => bullet(line)),
  ];
}

const DEBRIEF_PAGE_BODIES: Record<DebriefPage, (debrief: Debrief) => string[]> = {
  summary: summaryPage,
  promised: promisedPage,
  playbook: playbookPage,
};

function debriefContent(screen: DebriefScreen): Content {
  const { debrief, page } = screen;
  const pages = debriefPages(debrief);
  const shown = pages[page];
  const marker = pages.length > 1 ? ` ${page + 1}/${pages.length}` : "";
  return {
    title: `DEBRIEF - ${debrief.outcome.toUpperCase()}${marker}`,
    body: shown === undefined ? [] : fitLines(DEBRIEF_PAGE_BODIES[shown](debrief), BODY_LINES),
    hint: "Tap save  Scroll more  2xTap discard",
  };
}

type ActionKind = PlannedAction["kind"];
type ActionOf<K extends ActionKind> = Extract<PlannedAction, { kind: K }>;

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

function utcSlot(iso: string): string {
  const at = new Date(iso);
  return `${WEEKDAY.format(at)} ${at.toISOString().slice(11, 16)}`;
}

const ACTION_LABELS: { [K in ActionKind]: (action: ActionOf<K>) => string } = {
  TG_OPT_IN: (action) => `TG opt-in -> @${action.to}`,
  TG_MESSAGE: (action) => `TG msg -> @${action.to}`,
  NOTION_LOG_INTRO: (action) => `Notion: ${action.summary}`,
  NOTION_SAVE_CONTACT: (action) => `Notion: save ${action.name}`,
  GCAL_HOLD: (action) =>
    `Cal hold ${utcSlot(action.startIso)} ${action.free ? "(free)" : "(busy)"}`,
  NOTION_SAVE_CONVERSATION: () => "Notion: save conversation",
  NOTION_UPDATE_PERSON: (action) => `Notion: update ${action.name}`,
  NOTION_ADD_LESSONS: ({ lessons }) =>
    `Playbook: ${lessons.length} ${lessons.length === 1 ? "lesson" : "lessons"}`,
  TG_SELF_MESSAGE: () => "TG: recap to me",
  GMAIL_DRAFT: ({ to }) => (to === "" ? "Gmail draft" : `Gmail draft -> ${to}`),
};

function actionLabel<K extends ActionKind>(action: ActionOf<K>): string {
  const label: (action: ActionOf<K>) => string = ACTION_LABELS[action.kind];
  return label(action);
}

const PREVIEW_TITLES: Record<ActionPlan["kind"], string> = {
  WARM_INTRO: "INTRO PREVIEW",
  FOLLOW_UP: "FOLLOW-UP PREVIEW",
  DEBRIEF: "DEBRIEF - SAVE?",
};

function previewRowLabel(row: PreviewRow): string {
  switch (row.kind) {
    case "send":
      return "Send (5s undo)";
    case "item":
      return `${row.item.enabled ? "[x]" : "[ ]"} ${actionLabel(row.item.action)}`;
  }
}

function firstTelegramText(plan: ActionPlan): string | null {
  for (const { enabled, action } of plan.items) {
    if (enabled && (action.kind === "TG_OPT_IN" || action.kind === "TG_MESSAGE")) {
      return action.text;
    }
  }
  return null;
}

function previewContent(screen: PreviewScreen): Content {
  const rows = previewRows(screen.plan).map((row, index) =>
    selectable(previewRowLabel(row), index === screen.cursor),
  );
  const start = Math.max(0, screen.cursor - BODY_LINES + 1);
  const text = firstTelegramText(screen.plan);
  const quote = rows.length < BODY_LINES && text !== null ? wrap(`"${text}"`) : [];
  return {
    title: PREVIEW_TITLES[screen.plan.kind],
    body: [...rows.slice(start, start + BODY_LINES), ...quote],
    hint: "Tap select  Hold 2s send  2xTap cancel",
  };
}

const SCANNING: Content = {
  title: "SCAN BADGE",
  body: ["Point your phone at the QR code", "on their badge or Telegram profile."],
  hint: "2xTap cancel",
};

const BAR_CELLS = 10;

function countdownContent(nowMs: number, screen: CountdownScreen): Content {
  const remainingMs = Math.max(0, screen.endsAtMs - nowMs);
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  const filled = Math.ceil((remainingMs * BAR_CELLS) / COUNTDOWN_MS);
  const bar = `[${"#".repeat(filled)}${"-".repeat(BAR_CELLS - filled)}]`;
  const actions = screen.plan.items
    .filter((item) => item.enabled)
    .map((item) => `-> ${actionLabel(item.action)}`);
  return { title: `SENDING IN ${seconds}s`, body: [bar, ...actions], hint: "ANY INPUT = CANCEL" };
}

const UNPAIRED: Content = {
  title: "BACKCHANNEL",
  body: ["Not paired.", "Open Backchannel on your phone", "and enter your pairing code."],
  hint: "",
};

const OFFLINE_HINT = "Offline. Reconnecting...";

function screenContent(state: AppState): Content {
  const { screen } = state;
  switch (screen.kind) {
    case "radar":
      return radarContent(state, screen);
    case "intros":
      return introsContent(state, screen);
    case "dossier":
      return dossierContent(screen);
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
    case "scanning":
      return SCANNING;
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
// wrap() does the same first, so lines are measured as they will be drawn.
export function render(state: AppState): PageSpec {
  const content = contentFor(state);
  return {
    captureId: BODY_BOX.id,
    texts: [
      { ...TITLE_BOX, content: fitLine(lensAscii(content.title)) },
      { ...BODY_BOX, content: fitBody(content.body.map(lensAscii)) },
      { ...HINT_BOX, content: fitLine(lensAscii(content.hint)) },
    ],
  };
}
