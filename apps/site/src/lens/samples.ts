// Real pages for each moment of a conversation: the plugin's own screens, drawn from states the
// plugin reaches, with the repository's fixtures as the data and the tests' fixed clock.
import { FIXTURE_BRIEF, FIXTURE_CUES, FIXTURE_DEBRIEF } from "@wingman/shared";
import { render } from "../../../glasses/src/app/render";
import {
  type AppState,
  type BriefScreen,
  HOME_AT_REST,
  type Screen,
} from "../../../glasses/src/app/state";
import { NOW_MS, SAVE_PLAN, shown, stateOn } from "../../../glasses/src/app/test-fixtures";
import { type Page, toPage } from "./page";

export type SampleName = "home" | "research" | "brief" | "cue" | "debrief" | "preview";

/** The lens clock on every sample. */
export const SAMPLE_NOW = NOW_MS;

const briefOn = (page: number): BriefScreen => ({
  kind: "brief",
  brief: FIXTURE_BRIEF,
  page,
  returnTo: HOME_AT_REST,
});

const [sayCue] = FIXTURE_CUES;

const screens: Record<SampleName, Screen> = {
  home: HOME_AT_REST,
  research: {
    kind: "researching",
    steps: [
      { step: "profile", status: "done", detail: "" },
      { step: "playbook", status: "done", detail: "" },
      { step: "people", status: "done", detail: "" },
      { step: "posts", status: "started", detail: "" },
      { step: "web", status: "started", detail: "" },
    ],
    returnTo: HOME_AT_REST,
  },
  brief: briefOn(0),
  cue: {
    kind: "live",
    briefId: FIXTURE_BRIEF.id,
    brief: FIXTURE_BRIEF,
    phase: "listening",
    view: { kind: "cue" },
    cue: shown(sayCue, NOW_MS - 1500),
    pendingCue: null,
    heard: null,
    turn: null,
    lastThem: null,
    wearerSpoke: true,
    startedAtMs: NOW_MS - 90_000,
    endArmedAtMs: null,
    returnTo: briefOn(0),
  },
  debrief: { kind: "debrief", debrief: FIXTURE_DEBRIEF, plan: SAVE_PLAN, page: 0 },
  preview: {
    kind: "preview",
    plan: SAVE_PLAN,
    cursor: 0,
    holdStartedAtMs: null,
    returnTo: { kind: "debrief", debrief: FIXTURE_DEBRIEF, plan: SAVE_PLAN, page: 0 },
  },
};

const states = Object.fromEntries(
  Object.entries(screens).map(([name, screen]) => [name, stateOn(screen)]),
) as Record<SampleName, AppState>;

/** One page per moment of a conversation, drawn by the plugin's own screens from sample data. */
export const samplePages: Record<SampleName, Page> = Object.fromEntries(
  Object.entries(states).map(([name, state]) => [name, toPage(render(state), state.screen.kind)]),
) as Record<SampleName, Page>;

/** The samples in the order a conversation goes through them. */
export const SAMPLE_NAMES = Object.keys(screens) as SampleName[];
