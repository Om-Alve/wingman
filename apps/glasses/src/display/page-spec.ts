import { DISPLAY } from "@backchannel/shared";

export type Border = { width: number; color: number; radius: number };

export type TextBox = {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  content: string;
  border?: Border;
  padding?: number;
  brightness?: 0 | 1 | 2 | 3 | 4;
};

export type PageSpec = { texts: TextBox[]; captureId: number };

export type ContentChange = { id: number; name: string; content: string };

export type PageDiff =
  | { kind: "create" }
  | { kind: "none" }
  | { kind: "upgrade"; changes: ContentChange[] }
  | { kind: "rebuild" };

export const MAX_TEXT_BOXES = 8;
export const MAX_NAME_LENGTH = 16;
export const MAX_CONTENT_LENGTH = 1000;

function duplicates<T>(values: T[]): T[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

function insideCanvas(box: TextBox): boolean {
  return (
    box.x >= 0 &&
    box.y >= 0 &&
    box.width >= 0 &&
    box.height >= 0 &&
    box.x + box.width <= DISPLAY.width &&
    box.y + box.height <= DISPLAY.height
  );
}

export function validatePage(spec: PageSpec): string[] {
  const problems: string[] = [];
  const count = spec.texts.length;
  if (count < 1 || count > MAX_TEXT_BOXES) {
    problems.push(`page has ${count} text boxes; allowed 1 to ${MAX_TEXT_BOXES}`);
  }
  for (const id of duplicates(spec.texts.map((box) => box.id))) {
    problems.push(`duplicate id ${id}`);
  }
  for (const name of duplicates(spec.texts.map((box) => box.name))) {
    problems.push(`duplicate name "${name}"`);
  }
  for (const box of spec.texts) {
    if (box.name.length > MAX_NAME_LENGTH) {
      problems.push(
        `box ${box.id} name "${box.name}" is longer than ${MAX_NAME_LENGTH} characters`,
      );
    }
    if (!insideCanvas(box)) {
      problems.push(`box ${box.id} is outside the ${DISPLAY.width}x${DISPLAY.height} canvas`);
    }
    const length = [...box.content].length;
    if (length > MAX_CONTENT_LENGTH) {
      problems.push(`box ${box.id} content has ${length} characters; max ${MAX_CONTENT_LENGTH}`);
    }
  }
  if (!spec.texts.some((box) => box.id === spec.captureId)) {
    problems.push(`captureId ${spec.captureId} matches no box`);
  }
  return problems;
}

function sameBorder(a: Border | undefined, b: Border | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.width === b.width && a.color === b.color && a.radius === b.radius;
}

function sameLayout(a: TextBox, b: TextBox): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.padding === b.padding &&
    a.brightness === b.brightness &&
    sameBorder(a.border, b.border)
  );
}

export function diffPage(prev: PageSpec | null, next: PageSpec): PageDiff {
  if (prev === null) return { kind: "create" };
  const sameShape =
    prev.captureId === next.captureId &&
    prev.texts.length === next.texts.length &&
    prev.texts.every((box, index) => {
      const other = next.texts[index];
      return other !== undefined && sameLayout(box, other);
    });
  if (!sameShape) return { kind: "rebuild" };
  const changes = next.texts
    .filter((box, index) => box.content !== prev.texts[index]?.content)
    .map(({ id, name, content }) => ({ id, name, content }));
  return changes.length === 0 ? { kind: "none" } : { kind: "upgrade", changes };
}
