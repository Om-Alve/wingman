import { expect, test } from "vitest";
import { screenLogLine } from "./screen-log";

const TEXT = {
  title: "LIVE - TIM COOK",
  body: "SAY\nI built smolGPT.\n\nThem: What have you built?",
};

test("a dev build logs the screen kind and the lens text", () => {
  expect(screenLogLine("live", TEXT, true)).toBe(
    '[backchannel] screen live {"title":"LIVE - TIM COOK","body":"SAY\\nI built smolGPT.\\n\\nThem: What have you built?"}',
  );
});

test("a production build logs the screen kind and none of the lens text", () => {
  expect(screenLogLine("live", TEXT, false)).toBe("[backchannel] screen live");
});
