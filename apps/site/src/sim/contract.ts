/**
 * The contract between the in-browser simulation and the page. `src/sim` implements it; the demo
 * console and the sections only use what is declared here.
 *
 * The simulation runs the project's own code in the visitor's browser: the plugin's reducer and
 * screens from `apps/glasses`, talking to the scripted stand-in for the relay that the plugin's
 * tests and its built-in sample use (`apps/glasses/src/relay/fixture-link.ts`). Nothing leaves the
 * page, and no microphone is opened.
 */
import type { Brief, Cue, Debrief } from "@wingman/shared";
import type { AppState, Screen } from "../../../glasses/src/app/state";
import type { Page } from "../lens/page";

export type { Brief, Cue, Debrief } from "@wingman/shared";
export type { AppState, Screen } from "../../../glasses/src/app/state";
export type { Brightness, Container, Frame, Page, TextContainer } from "../lens/page";

/** What the temple or the R1 ring does. A hold is `hold_start`, then `hold_end` on release. */
export type LensInput =
  | "tap"
  | "double_tap"
  | "scroll_up"
  | "scroll_down"
  | "hold_start"
  | "hold_end";

/**
 * The plugin's screen kinds: home, recent, listening, researching, brief, live, wrapping, debrief,
 * preview, countdown.
 */
export type ScreenId = Screen["kind"];

export type ActivitySource =
  /** The wearer's gestures and what the plugin sent. */
  | "glasses"
  /** What the microphone heard: the wearer's instruction, and each line of the conversation. */
  | "mic"
  /** One research source reporting: the profile, the playbook, LinkedIn, posts, the web. */
  | "research"
  /** The coach: a brief written, a cue shown or held back, a debrief written. */
  | "coach"
  /** A write to Notion: the conversation page, the person page, the playbook lessons. */
  | "notion";

/** One thing that happened off the lens. */
export interface ActivityEvent {
  id: number;
  /** Milliseconds since the epoch. */
  at: number;
  source: ActivitySource;
  /** One line of plain text. */
  title: string;
  /** An optional body of plain text, which may have several lines. */
  detail?: string;
}

/** One line of the conversation, as the relay decided who said it. */
export interface HeardLine {
  id: number;
  at: number;
  speaker: "me" | "them" | "unknown";
  text: string;
  /** False while the line is still being spoken. */
  final: boolean;
  /** The cue the coach showed for this line, if it showed one. */
  cue?: Cue;
}

/** One write the wearer approved, as the stand-in relay reported it done. */
export interface SavedWrite {
  id: number;
  at: number;
  /** Such as "Conversation with Elena Marsh", "Elena Marsh" or "2 lessons". */
  title: string;
  /** Where it went in Notion: the conversations database, the people database, the playbook. */
  destination: "conversations" | "people" | "playbook";
  /** The lines written, such as the lessons. */
  lines: string[];
}

export interface DemoSnapshot {
  /** Exactly what the plugin's `render` returned, as the lens renderer takes it. */
  page: Page;
  screen: ScreenId;
  /** The plugin's whole state, for a guide that needs more than the screen kind. */
  state: AppState;
  /** The microphone is open: an instruction is being recorded, or a conversation is live. */
  micOpen: boolean;
  /** The brief on the lens or behind the live conversation, if there is one. */
  brief: Brief | null;
  /** The lines of the live or the last conversation, oldest first. */
  heard: HeardLine[];
  /** The debrief of the last conversation, once written. */
  debrief: Debrief | null;
  /** What has been written to the (pretend) Notion in this session, oldest first. */
  saved: SavedWrite[];
  /** Oldest first. */
  activity: ActivityEvent[];
}

/** The timings `createDemo(options?)` takes, each optional, with defaults that make a good demo. */
export interface DemoOptions {
  /** How long each research source takes to report. */
  researchStepMs?: number;
  /** The pause between the lines of the scripted conversation. */
  liveStepMs?: number;
  /** Between the words of a scripted line. */
  wordMs?: number;
}

export interface Demo {
  /** For React's useSyncExternalStore: the snapshot is the same object until something changes. */
  subscribe(listener: () => void): () => void;
  getSnapshot(): DemoSnapshot;

  /** One input from the temple or the ring. */
  input(event: LensInput): void;

  /** What the microphone hears on the next hold: a person, a company and a goal. */
  setUtterance(text: string): void;
  /** The sentence it hears unless `setUtterance` says otherwise. */
  readonly defaultUtterance: string;
  /** A few sentences to offer, the default first. */
  readonly utterances: readonly string[];

  /** Back to the first screen: no brief, no conversation, nothing saved. */
  reset(): void;
  /**
   * Stops every timer and drops the run. The demo starts on the first `subscribe` or action, and
   * after a dispose the next one starts it afresh (React StrictMode disposes and resubscribes).
   */
  dispose(): void;
}
