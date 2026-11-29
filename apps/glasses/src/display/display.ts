import { diffPage, type PageSpec, validatePage } from "./page-spec";

// show resolves to whether the page reached the lens. One that a newer show replaced while it
// waited is never drawn.
export interface Display {
  show(spec: PageSpec): Promise<boolean>;
}

export type DisplayOp =
  | { op: "create"; spec: PageSpec }
  | { op: "rebuild"; spec: PageSpec }
  | { op: "upgrade"; id: number; name: string; content: string };

export function planShow(prev: PageSpec | null, next: PageSpec): DisplayOp[] {
  const diff = diffPage(prev, next);
  switch (diff.kind) {
    case "create":
      return [{ op: "create", spec: next }];
    case "rebuild":
      return [{ op: "rebuild", spec: next }];
    case "upgrade":
      return diff.changes.map((change) => ({ op: "upgrade", ...change }));
    case "none":
      return [];
  }
}

export function createDisplay(apply: (op: DisplayOp) => Promise<void>): Display {
  let current: PageSpec | null = null;
  let newest: PageSpec | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  // Each write to the lens takes a round trip, so pages that queue up behind a slow one are
  // skipped for the newest, and a cue is not drawn after a backlog of words already heard.
  async function render(spec: PageSpec): Promise<boolean> {
    if (spec !== newest) return false;
    const problems = validatePage(spec);
    if (problems.length > 0) throw new Error(`invalid page: ${problems.join("; ")}`);
    for (const op of planShow(current, spec)) await apply(op);
    current = spec;
    return true;
  }

  return {
    show(spec) {
      newest = spec;
      const run = queue.then(() => render(spec));
      // A failed show must not block the shows queued behind it.
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
