import { expect, test } from "vitest";
import { screenLogLine } from "./screen-log";

const TEXT = {
  title: "Live - Tim Cook",
  body: "SAY\nI built smolGPT.\n\nThem: What have you built?",
};

test("a dev build logs the screen kind and the lens text", () => {
  expect(screenLogLine("live", TEXT, true)).toBe(
    '[wingman] screen live {"title":"Live - Tim Cook","body":"SAY\\nI built smolGPT.\\n\\nThem: What have you built?"}',
  );
});

test("a production build logs the screen kind and none of the lens text", () => {
  expect(screenLogLine("live", TEXT, false)).toBe("[wingman] screen live");
});
