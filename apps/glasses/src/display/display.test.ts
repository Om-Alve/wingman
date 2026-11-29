import { describe, expect, test } from "vitest";
import { createDisplay } from "./display";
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

  test("shows issued together draw only the last", async () => {
    const display = createMemoryDisplay();
    const drawn = await Promise.all([
      display.show(page("one")),
      display.show(page("two")),
      display.show(page("three")),
    ]);
    expect(drawn).toEqual([false, false, true]);
    expect(display.ops).toEqual([{ op: "create", spec: page("three") }]);
  });

  test("pages shown during a slow write skip to the newest once it lands", async () => {
    const applied: string[] = [];
    let finish = () => {};
    const display = createDisplay(async (op) => {
      applied.push(op.op === "upgrade" ? op.content : (op.spec.texts[1]?.content ?? ""));
      if (applied.length === 1) await new Promise<void>((resolve) => (finish = resolve));
    });
    const first = display.show(page("one"));
    await Promise.resolve();
    const later = [display.show(page("two")), display.show(page("three"))];
    finish();
    expect(await Promise.all([first, ...later])).toEqual([true, false, true]);
    expect(applied).toEqual(["one", "three"]);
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
