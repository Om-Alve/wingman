import {
  type ContactDossier,
  type ContactSource,
  DISPLAY,
  type RadarSnapshot,
} from "@backchannel/shared";
import type { PageSpec, TextBox } from "../display/page-spec";
import {
  type AppState,
  type DossierScreen,
  dossierPageCount,
  firstName,
  type IntrosScreen,
  type ListeningScreen,
  type RadarScreen,
  radarItemLabel,
  radarMenu,
} from "./state";
import { BODY_LINES, fitBody, fitLine, LINE_CHARS, wrapWords } from "./text";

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
    body: [...nextLines, status, "", ...menu],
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
    body: screen.transcript.trim() === "" ? [empty] : wrapWords(screen.transcript),
    hint: recording ? "Tap stop  2xTap cancel" : "2xTap cancel",
  };
}

function contentFor(state: AppState): Content {
  const { screen } = state;
  switch (screen.kind) {
    case "radar":
      return radarContent(state, screen);
    case "intros":
      return introsContent(state, screen);
    case "dossier":
      return dossierContent(screen);
    case "listening":
      return listeningContent(screen);
  }
}

export function render(state: AppState): PageSpec {
  const content = contentFor(state);
  return {
    captureId: BODY_BOX.id,
    texts: [
      { ...TITLE_BOX, content: fitLine(content.title) },
      { ...BODY_BOX, content: fitBody(content.body) },
      { ...HINT_BOX, content: fitLine(state.notice ?? content.hint) },
    ],
  };
}
