import { expect, test } from "vitest";
import { normalizeHandle } from "./index";

test("normalizeHandle trims, strips one leading @, and lowercases", () => {
  expect(normalizeHandle("  @AlexChen ")).toBe("alexchen");
  expect(normalizeHandle("maya")).toBe("maya");
  expect(normalizeHandle("@@odd")).toBe("@odd");
});
