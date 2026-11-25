import { diffPage, type PageSpec, validatePage } from "./page-spec";

export interface Display {
  show(spec: PageSpec): Promise<void>;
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
  let queue: Promise<void> = Promise.resolve();

  async function render(spec: PageSpec): Promise<void> {
    const problems = validatePage(spec);
    if (problems.length > 0) throw new Error(`invalid page: ${problems.join("; ")}`);
    for (const op of planShow(current, spec)) await apply(op);
    current = spec;
  }

  return {
    show(spec) {
      const run = queue.then(() => render(spec));
      // A failed show must not block the shows queued behind it.
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
