import { expect, test } from "vitest";
import { DISPLAY } from "./index";

test("display matches the G2 lens canvas", () => {
  expect(DISPLAY).toEqual({ width: 576, height: 288 });
});
