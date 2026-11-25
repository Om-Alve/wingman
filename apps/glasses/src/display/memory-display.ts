import { createDisplay, type Display } from "./display";
import type { PageSpec } from "./page-spec";

export type RecordedOp =
  | { op: "create" | "rebuild"; spec: PageSpec }
  | { op: "upgrade"; id: number; content: string };

export type MemoryDisplay = Display & { readonly ops: readonly RecordedOp[] };

export function createMemoryDisplay(): MemoryDisplay {
  const ops: RecordedOp[] = [];
  const display = createDisplay(async (op) => {
    ops.push(op.op === "upgrade" ? { op: "upgrade", id: op.id, content: op.content } : op);
  });
  return { ops, show: (spec) => display.show(spec) };
}
