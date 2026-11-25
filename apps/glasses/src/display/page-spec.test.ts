import { describe, expect, test } from "vitest";
import { diffPage, type PageSpec, type TextBox, validatePage } from "./page-spec";

const header: TextBox = {
  id: 1,
  name: "header",
  x: 0,
  y: 0,
  width: 576,
  height: 48,
  content: "HI",
};
const body: TextBox = { id: 2, name: "body", x: 0, y: 48, width: 576, height: 240, content: "one" };
const page: PageSpec = { texts: [header, body], captureId: 2 };

describe("diffPage", () => {
  test("creates when there is no previous page", () => {
    expect(diffPage(null, page)).toEqual({ kind: "create" });
  });

  test("does nothing for an identical page", () => {
    const copy: PageSpec = { texts: [{ ...header }, { ...body }], captureId: 2 };
    expect(diffPage(page, copy)).toEqual({ kind: "none" });
  });

  test("upgrades only the boxes whose content changed", () => {
    const next: PageSpec = { texts: [header, { ...body, content: "two" }], captureId: 2 };
    expect(diffPage(page, next)).toEqual({
      kind: "upgrade",
      changes: [{ id: 2, name: "body", content: "two" }],
    });
  });

  test("rebuilds on a geometry change", () => {
    const next: PageSpec = { texts: [header, { ...body, height: 200 }], captureId: 2 };
    expect(diffPage(page, next)).toEqual({ kind: "rebuild" });
  });

  test("rebuilds on a style change even when content also changed", () => {
    const next: PageSpec = {
      texts: [header, { ...body, content: "two", border: { width: 1, color: 15, radius: 4 } }],
      captureId: 2,
    };
    expect(diffPage(page, next)).toEqual({ kind: "rebuild" });
  });

  test("rebuilds when the capturing box moves", () => {
    expect(diffPage(page, { ...page, captureId: 1 })).toEqual({ kind: "rebuild" });
  });

  test("rebuilds when a box is added", () => {
    const footer: TextBox = { ...body, id: 3, name: "footer", y: 0, height: 10 };
    expect(diffPage(page, { texts: [header, body, footer], captureId: 2 })).toEqual({
      kind: "rebuild",
    });
  });
});

describe("validatePage", () => {
  test("accepts a valid page", () => {
    expect(validatePage(page)).toEqual([]);
  });

  test("rejects an empty page", () => {
    expect(validatePage({ texts: [], captureId: 1 })).toEqual([
      "page has 0 text boxes; allowed 1 to 8",
      "captureId 1 matches no box",
    ]);
  });

  test("rejects more than eight boxes", () => {
    const texts = Array.from({ length: 9 }, (_, i) => ({
      ...body,
      id: i,
      name: `b${i}`,
      y: 0,
      height: 10,
    }));
    expect(validatePage({ texts, captureId: 0 })).toEqual([
      "page has 9 text boxes; allowed 1 to 8",
    ]);
  });

  test("rejects duplicate ids and names", () => {
    expect(
      validatePage({ texts: [header, { ...body, id: 1, name: "header" }], captureId: 1 }),
    ).toEqual(["duplicate id 1", 'duplicate name "header"']);
  });

  test("rejects a name longer than 16 characters", () => {
    const named = { ...body, name: "seventeen-chars-x" };
    expect(validatePage({ texts: [named], captureId: 2 })).toEqual([
      'box 2 name "seventeen-chars-x" is longer than 16 characters',
    ]);
  });

  test("rejects boxes outside the canvas", () => {
    const wide = { ...header, width: 577 };
    const low = { ...body, y: 49 };
    const negative = { ...body, id: 3, name: "neg", x: -1, height: 10 };
    expect(validatePage({ texts: [wide, low, negative], captureId: 2 })).toEqual([
      "box 1 is outside the 576x288 canvas",
      "box 2 is outside the 576x288 canvas",
      "box 3 is outside the 576x288 canvas",
    ]);
  });

  test("rejects content over 1000 characters", () => {
    const long = { ...body, content: "x".repeat(1001) };
    expect(validatePage({ texts: [header, long], captureId: 2 })).toEqual([
      "box 2 content has 1001 characters; max 1000",
    ]);
    expect(
      validatePage({ texts: [header, { ...body, content: "x".repeat(1000) }], captureId: 2 }),
    ).toEqual([]);
  });

  test("rejects a captureId that names no box", () => {
    expect(validatePage({ ...page, captureId: 7 })).toEqual(["captureId 7 matches no box"]);
  });
});
