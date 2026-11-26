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
      "[relay] telegram adapter: fake",
    ];
    expect(adapterModes(lines)).toEqual({
      stt: "live",
      llm: "live",
      profile: "live",
      research: "live",
      social: "fake",
      telegram: "fake",
    });
  });

  it("reads a polling bot as a live telegram adapter", () => {
    const lines = ["[relay] llm adapter: fake", "[relay] telegram bot @backchannel_bot polling"];
    expect(adapterModes(lines)).toEqual({ llm: "fake", telegram: "live" });
  });

  it("names nothing it was not told", () => {
    expect(adapterModes(["[relay] config: NOTION_TOKEN is required"])).toEqual({});
  });
});
