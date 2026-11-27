import { describe, expect, it } from "vitest";
import { saidCue } from "./words";

describe("saidCue", () => {
  it("marks a 3-5 word memory cue as said when the wearer expands it into a sentence", () => {
    expect(
      saidCue(
        "At my last job we led the Stripe migration and it was a huge reliability win for checkout.",
        "Mention Stripe migration win",
      ),
    ).toBe(true);
  });

  it("ignores short generic replies", () => {
    expect(saidCue("Right, sounds good to me.", "Mention Stripe migration win")).toBe(false);
  });

  it("does not match two-key-word cues by key words alone", () => {
    expect(
      saidCue(
        "I have been thinking a lot about the Q3 bottleneck across our backend team.",
        "Ask their Q3 bottleneck",
      ),
    ).toBe(false);
  });
});
