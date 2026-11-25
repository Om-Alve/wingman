import { describe, expect, test } from "vitest";
import { createMemoryDisplay } from "./memory-display";
import type { PageSpec } from "./page-spec";

function page(body: string, bodyHeight = 240): PageSpec {
  return {
    captureId: 2,
    texts: [
      { id: 1, name: "header", x: 0, y: 0, width: 576, height: 48, content: "HI" },
      { id: 2, name: "body", x: 0, y: 48, width: 576, height: bodyHeight, content: body },
    ],
  };
}

describe("display show logic", () => {
  test("a content-only change after the first page is one upgrade", async () => {
    const display = createMemoryDisplay();
    await display.show(page("one"));
    await display.show(page("two"));
    expect(display.ops).toEqual([
      { op: "create", spec: page("one") },
      { op: "upgrade", id: 2, content: "two" },
    ]);
  });

  test("a geometry change is a rebuild", async () => {
    const display = createMemoryDisplay();
    await display.show(page("one"));
    await display.show(page("one", 200));
    expect(display.ops).toEqual([
      { op: "create", spec: page("one") },
      { op: "rebuild", spec: page("one", 200) },
    ]);
  });

  test("an identical page sends nothing", async () => {
    const display = createMemoryDisplay();
    await display.show(page("one"));
    await display.show(page("one"));
    expect(display.ops).toEqual([{ op: "create", spec: page("one") }]);
  });

  test("shows issued together apply in call order", async () => {
    const display = createMemoryDisplay();
    await Promise.all([
      display.show(page("one")),
      display.show(page("two")),
      display.show(page("three")),
    ]);
    expect(display.ops).toEqual([
      { op: "create", spec: page("one") },
      { op: "upgrade", id: 2, content: "two" },
      { op: "upgrade", id: 2, content: "three" },
    ]);
  });

  test("an invalid page is rejected and later shows still work", async () => {
    const display = createMemoryDisplay();
    await expect(display.show({ ...page("one"), captureId: 9 })).rejects.toThrow(
      "invalid page: captureId 9 matches no box",
    );
    await display.show(page("one"));
    expect(display.ops).toEqual([{ op: "create", spec: page("one") }]);
  });
});
