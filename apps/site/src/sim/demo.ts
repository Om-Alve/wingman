import {
  type ActionPlan,
  type Brief,
  type ClientMessage,
  type Debrief,
  PROTOCOL_VERSION,
  type ServerMessage,
} from "@wingman/shared";
import { type AppEvent, type Effect, reduce } from "../../../glasses/src/app/reduce";
import { render } from "../../../glasses/src/app/render";
import { type AppState, initialState } from "../../../glasses/src/app/state";
import { diffPage, type PageSpec } from "../../../glasses/src/display/page-spec";
import { createFixtureLink } from "../../../glasses/src/relay/fixture-link";
import { toPage } from "../lens/page";
import type {
  ActivityEvent,
  ActivitySource,
  Demo,
  DemoOptions,
  DemoSnapshot,
  HeardLine,
  LensInput,
  SavedWrite,
  ScreenId,
} from "./contract";

const TICK_MS = 250;
const FIXTURE_DELAY_MS = 400;
const ACTIVITY_MAX = 60;

// Only a sentence naming Elena gets the fixture's own brief, so both sentences name her.
const UTTERANCES = [
  "Elena Volkova from TonX, I want to get a Demo Day slot",
  "Elena from TonX",
] as const;

const GESTURES: Record<LensInput, string> = {
  tap: "You tapped",
  double_tap: "You double tapped",
  scroll_up: "You scrolled up",
  scroll_down: "You scrolled down",
  hold_start: "You pressed and held",
  hold_end: "You released the hold",
};

const SCREENS: Record<ScreenId, string> = {
  home: "home",
  recent: "the recent conversations",
  listening: "listening",
  researching: "research",
  brief: "the brief",
  live: "the live conversation",
  wrapping: "wrapping up",
  debrief: "the debrief",
  preview: "the save preview",
  countdown: "the undo countdown",
};

const SOURCES: Record<string, string> = {
  profile: "Your profile",
  playbook: "Your playbook",
  people: "LinkedIn",
  posts: "Their posts",
  web: "The web",
  x: "X",
  writing: "The coach",
};

type Run = {
  state: AppState;
  shown: PageSpec;
  link: ReturnType<typeof createFixtureLink>;
  open: boolean;
  timer: ReturnType<typeof setInterval>;
  plan: ActionPlan | null;
};

function savedWrites(plan: ActionPlan, debrief: Debrief | null, ids: string[], at: number) {
  const writes: Omit<SavedWrite, "id">[] = [];
  for (const item of plan.items) {
    if (!ids.includes(item.id)) continue;
    const { action } = item;
    switch (action.kind) {
      case "NOTION_SAVE_CONVERSATION":
        writes.push({
          at,
          title: action.title,
          destination: "conversations",
          lines: debrief === null ? [] : [debrief.recap, `Next: ${debrief.nextStep}`],
        });
        break;
      case "NOTION_UPDATE_PERSON":
        writes.push({
          at,
          title: action.name,
          destination: "people",
          lines: debrief === null ? [] : debrief.commitments.map((c) => c.text),
        });
        break;
      case "NOTION_ADD_LESSONS":
        writes.push({
          at,
          title: `${action.lessons.length} ${action.lessons.length === 1 ? "lesson" : "lessons"}`,
          destination: "playbook",
          lines: [...action.lessons],
        });
        break;
    }
  }
  return writes;
}

export function createDemo(options: DemoOptions = {}): Demo {
  const listeners = new Set<() => void>();
  let utterance: string = UTTERANCES[0];
  let run: Run | null = null;
  let nextId = 1;
  let snapshot: DemoSnapshot | null = null;
  let micOpen = false;
  let brief: Brief | null = null;
  let heard: HeardLine[] = [];
  let debrief: Debrief | null = null;
  let saved: SavedWrite[] = [];
  let activity: ActivityEvent[] = [];

  const log = (source: ActivitySource, title: string, detail?: string) => {
    const event: ActivityEvent = { id: nextId++, at: Date.now(), source, title };
    if (detail !== undefined) event.detail = detail;
    activity = [...activity, event].slice(-ACTIVITY_MAX);
  };

  const changed = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  const freshSnapshot = (state: AppState): DemoSnapshot => ({
    page: toPage(render(state), state.screen.kind),
    screen: state.screen.kind,
    state,
    micOpen,
    brief,
    heard,
    debrief,
    saved,
    activity,
  });

  const perform = (current: Run, effect: Effect) => {
    switch (effect.type) {
      case "send":
        send(current, effect.message);
        return;
      case "mic":
        micOpen = effect.open;
        return;
      case "exit":
        restart();
        return;
      case "sample":
      case "reconnect":
        return;
    }
  };

  // The visitor's sentence stands in for the fixture's scripted one, so the brief is for it.
  const send = (current: Run, message: ClientMessage) => {
    if (message.type !== "audio_stop") {
      current.link.send(message);
      return;
    }
    const text = utterance;
    setTimeout(() => {
      if (current.open) receive(current, { type: "transcript", text, final: true });
    }, FIXTURE_DELAY_MS);
    current.link.send({ type: "utterance", text });
  };

  // Returns whether anything the snapshot shows changed.
  const dispatch = (current: Run, event: AppEvent): boolean => {
    const step = reduce(current.state, event);
    const before = current.state;
    current.state = step.state;
    const mic = micOpen;
    for (const effect of step.effects) perform(current, effect);
    if (run !== current) return true;
    const spec = render(current.state);
    const visible = diffPage(current.shown, spec).kind !== "none";
    if (visible) current.shown = spec;
    return visible || mic !== micOpen || before.screen.kind !== current.state.screen.kind;
  };

  const updateHeard = (message: Extract<ServerMessage, { type: "heard" }>) => {
    const last = heard.at(-1);
    const inProgress = last !== undefined && !last.final ? last : null;
    if (message.speaker === "unknown") {
      heard = inProgress
        ? [...heard.slice(0, -1), { ...inProgress, text: message.text }]
        : [
            ...heard,
            { id: nextId++, at: Date.now(), speaker: "unknown", text: message.text, final: false },
          ];
      return;
    }
    const line: HeardLine = {
      id: inProgress?.id ?? nextId++,
      at: inProgress?.at ?? Date.now(),
      speaker: message.speaker,
      text: message.text,
      final: true,
    };
    heard = inProgress ? [...heard.slice(0, -1), line] : [...heard, line];
    log("mic", `${message.speaker === "me" ? "You said" : "They said"}: "${message.text}"`);
  };

  const observe = (current: Run, message: ServerMessage) => {
    switch (message.type) {
      case "transcript":
        log("mic", `The mic heard: "${message.text}"`);
        return;
      case "research_progress":
        if (message.status === "started") return;
        if (message.step === "writing") return;
        log(
          "research",
          message.status === "done"
            ? `${SOURCES[message.step] ?? message.step} reported.`
            : `${SOURCES[message.step] ?? message.step} failed.`,
          message.detail,
        );
        return;
      case "brief": {
        const answers = brief?.id === message.brief.id && (message.brief.ifAsked?.length ?? 0) > 0;
        brief = message.brief;
        log(
          "coach",
          answers
            ? `The coach prepared ${message.brief.ifAsked?.length ?? 0} answers for ${message.brief.person.name}.`
            : `The coach wrote the brief for ${message.brief.person.name}.`,
          message.brief.goal === "" ? undefined : `Goal: ${message.brief.goal}`,
        );
        return;
      }
      case "live_state":
        if (message.state === "listening") {
          heard = [];
          debrief = null;
          log("mic", "The conversation started and the mic is listening.");
        } else if (message.state === "ended") {
          log("mic", "The conversation ended.");
        }
        return;
      case "heard":
        updateHeard(message);
        return;
      case "cue": {
        const at = heard.map((line) => line.speaker).lastIndexOf("them");
        if (at >= 0)
          heard = heard.map((line, i) => (i === at ? { ...line, cue: message.cue } : line));
        log("coach", `The coach showed a cue: "${message.cue.text}"`);
        return;
      }
      case "no_cue":
        log("coach", "The coach held back, as that line needed no cue.");
        return;
      case "debrief":
        debrief = message.debrief;
        current.plan = message.plan;
        log("coach", "The coach wrote the debrief.", message.debrief.recap);
        return;
      case "executed": {
        const plan = current.plan;
        if (plan === null || plan.id !== message.planId) return;
        const ok = message.results.filter((r) => r.ok).map((r) => r.itemId);
        const writes = savedWrites(plan, debrief, ok, Date.now()).map((w) => ({
          ...w,
          id: nextId++,
        }));
        saved = [...saved, ...writes];
        for (const write of writes) {
          log(
            "notion",
            `Notion saved ${write.title} to ${write.destination}.`,
            write.lines.join("\n"),
          );
        }
        return;
      }
      case "error":
        log("coach", `The relay said: ${message.message}.`);
        return;
      case "snapshot":
      case "stage_progress":
      case "brief_staged":
      case "stage_failed":
        return;
    }
  };

  const receive = (current: Run, message: ServerMessage) => {
    observe(current, message);
    dispatch(current, { type: "server", message });
    changed();
  };

  const start = (): Run => {
    const link = createFixtureLink({
      now: () => new Date(),
      delayMs: FIXTURE_DELAY_MS,
      researchStepMs: options.researchStepMs ?? 500,
      ...(options.liveStepMs === undefined ? {} : { liveStepMs: options.liveStepMs }),
      ...(options.wordMs === undefined ? {} : { wordMs: options.wordMs }),
    });
    const state = initialState(Date.now(), "fixture");
    const current: Run = {
      state,
      shown: render(state),
      link,
      open: true,
      plan: null,
      timer: setInterval(() => {
        if (current.open && dispatch(current, { type: "tick", nowMs: Date.now() })) changed();
      }, TICK_MS),
    };
    run = current;
    link.onMessage((message) => {
      if (current.open) receive(current, message);
    });
    link.send({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" });
    return current;
  };

  const stop = () => {
    if (run === null) return;
    run.open = false;
    clearInterval(run.timer);
    run = null;
    micOpen = false;
    brief = null;
    heard = [];
    debrief = null;
    saved = [];
    activity = [];
  };

  const restart = () => {
    stop();
    start();
    changed();
  };

  const ensure = (): Run => run ?? start();

  return {
    subscribe(listener) {
      listeners.add(listener);
      ensure();
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      const current = ensure();
      snapshot ??= freshSnapshot(current.state);
      return snapshot;
    },
    input(event) {
      const current = ensure();
      const from = current.state.screen.kind;
      dispatch(current, { type: "input", input: event, atMs: Date.now() });
      if (run === current) {
        const to = current.state.screen.kind;
        log(
          "glasses",
          `${GESTURES[event]}.`,
          to === from ? `The lens stays on ${SCREENS[to]}.` : `The lens moves to ${SCREENS[to]}.`,
        );
      }
      changed();
    },
    setUtterance(text) {
      utterance = text.trim() === "" ? UTTERANCES[0] : text;
    },
    defaultUtterance: UTTERANCES[0],
    utterances: UTTERANCES,
    reset: restart,
    dispose() {
      stop();
      snapshot = null;
    },
  };
}
