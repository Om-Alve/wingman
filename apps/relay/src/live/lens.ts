// What the lens waits on, and how each wait ends. The lens shows ANALYZING... from a turn's
// final unknown line, and from the wearer's tap, until a cue, a no_cue, or the turn shown as the
// wearer's ends it. Every wait ends in exactly one outcome, decided here from the events of its
// turn or tap; the live service sends what these functions say.

// A finished turn by its index, or the wearer's tap.
export type Item = number | "tap";

// Why a wait ended with no line: the decider planned none, sure or unsure who spoke; the cue
// model wrote nothing, or failed; its cue repeated a line, or was for a turn that was not theirs;
// or no request was left to ask about the turn.
export type NoLine = "quiet" | "unsure" | "empty" | "failed" | "repeat" | "not_them" | "unasked";

// speech: the turn is still being spoken. decider: the decider is deciding it. cue: a cue
// request answers it, already running or held (run) or still to start; line marks a wait the
// coach expects a line for. nothing: its handling ended with no line.
export type Wait =
  | { on: "speech" }
  | { on: "decider" }
  | { on: "cue"; line: boolean; run: boolean }
  | { on: "nothing"; why: NoLine };

export type Outcome =
  | { item: Item; by: "cue" }
  | { item: Item; by: "wearer" }
  | { item: Item; by: "no_cue"; why: NoLine };

export type Waits = ReadonlyMap<Item, Wait>;

export const NO_WAITS: Waits = new Map();

// shown opens a wait, unless one is open for the item. now moves an open wait on. A request that
// starts carries every wait still to start with it, and one that ends without a cue and without
// another request after it ends the waits of the turn it was about and of the tap. A cue ends
// every wait, as the lens takes it for the answer to whatever it waits on; the turn shown as the
// wearer's ends its own.
export type LensEvent =
  | { type: "shown"; item: Item; wait: Wait }
  | { type: "now"; item: Item; wait: Wait }
  | { type: "run_started" }
  | { type: "run_ended"; why: NoLine; stale: boolean; target: number | null }
  | { type: "cue" }
  | { type: "wearer"; index: number };

export type LensStep = { waits: Waits; outcomes: Outcome[] };

function update(waits: Waits, change: (item: Item, wait: Wait) => Wait): Waits {
  return new Map([...waits].map(([item, wait]) => [item, change(item, wait)]));
}

function told(waits: Waits): LensStep {
  const next = new Map(waits);
  const outcomes: Outcome[] = [];
  for (const [item, wait] of waits) {
    if (wait.on !== "nothing") continue;
    next.delete(item);
    outcomes.push({ item, by: "no_cue", why: wait.why });
  }
  return { waits: next, outcomes };
}

export function noteLens(waits: Waits, event: LensEvent): LensStep {
  switch (event.type) {
    case "shown":
      return waits.has(event.item)
        ? { waits, outcomes: [] }
        : { waits: new Map([...waits, [event.item, event.wait]]), outcomes: [] };
    case "now":
      return waits.has(event.item)
        ? { waits: new Map([...waits, [event.item, event.wait]]), outcomes: [] }
        : { waits, outcomes: [] };
    case "run_started":
      return {
        waits: update(waits, (_item, wait) => (wait.on === "cue" ? { ...wait, run: true } : wait)),
        outcomes: [],
      };
    // A run answers its target turn and the tap. Other waits it carried still need a request
    // of their own, as do all of them when the run went stale.
    case "run_ended":
      return {
        waits: update(waits, (item, wait) => {
          if (wait.on !== "cue" || !wait.run) return wait;
          const answered = !event.stale && (item === "tap" || item === event.target);
          return answered ? { on: "nothing", why: event.why } : { ...wait, run: false };
        }),
        outcomes: [],
      };
    case "cue":
      return { waits: NO_WAITS, outcomes: [...waits.keys()].map((item) => ({ item, by: "cue" })) };
    case "wearer": {
      if (!waits.has(event.index)) return { waits, outcomes: [] };
      const next = new Map(waits);
      next.delete(event.index);
      return { waits: next, outcomes: [{ item: event.index, by: "wearer" }] };
    }
  }
}

// A wait the coach expects a line for: a turn being decided, a turn decided to need one, or a
// tap. The lens shows one wait at a time, so a no_cue would end it too.
const expectsLine = (wait: Wait) => wait.on === "decider" || (wait.on === "cue" && wait.line);

// Whether to send no_cue now, and which waits it ends. idle says no request runs, none is held,
// and none is about to start, so a wait for a request that never started has none coming. A wait
// that ended with no line is told at once, unless a line is still expected for another wait,
// whose cue would answer both.
export function replyLens(waits: Waits, idle: boolean): LensStep & { noCue: boolean } {
  const swept = idle
    ? update(waits, (_item, wait) =>
        wait.on === "cue" ? { on: "nothing", why: wait.run ? "empty" : "unasked" } : wait,
      )
    : waits;
  const ending = [...swept.values()].some((wait) => wait.on === "nothing");
  if (!ending || [...swept.values()].some(expectsLine)) {
    return { waits: swept, outcomes: [], noCue: false };
  }
  return { ...told(swept), noCue: true };
}
