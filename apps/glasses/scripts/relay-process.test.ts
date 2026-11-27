import { describe, expect, it } from "vitest";
import { adapterModes } from "./relay-process.mjs";

describe("adapterModes", () => {
  it("reads every adapter the relay names at start", () => {
    const lines = [
      "[relay] listening on http://localhost:8856 (WebSocket /ws)",
      "[relay] dev routes enabled",
      "[relay] stt adapter: live",
      "[relay] llm adapter: live (claude-opus-5-5, briefs claude-opus-5-5)",
      "[relay] research adapters: profile live, research live, social fake",
      "[relay] cue adapter: live (luna-hermes)",
    ];
    expect(adapterModes(lines)).toEqual({
      stt: "live",
      llm: "live",
      profile: "live",
      research: "live",
      social: "fake",
      cue: "live",
    });
  });

  it("names nothing it was not told", () => {
    expect(adapterModes(["[relay] config: NOTION_TOKEN is required"])).toEqual({});
  });
});
