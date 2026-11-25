import {
  type CreateStartUpPageContainer,
  type RebuildPageContainer,
  StartUpPageCreateResult,
  type TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import { describe, expect, test, vi } from "vitest";
import { echoPage } from "../echo-page";
import { createSdkDisplay } from "./sdk-display";

function fakeBridge(createResult = StartUpPageCreateResult.success) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const bridge = {
    createStartUpPageContainer: async (c: CreateStartUpPageContainer) => {
      calls.push(["create", c.toJson()]);
      return createResult;
    },
    rebuildPageContainer: async (c: RebuildPageContainer) => {
      calls.push(["rebuild", c.toJson()]);
      return true;
    },
    textContainerUpgrade: async (c: TextContainerUpgrade) => {
      calls.push(["upgrade", c.toJson()]);
      return true;
    },
  };
  return { bridge, calls };
}

describe("sdk display", () => {
  test("creates the page, then sends a content change as a text upgrade", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { bridge, calls } = fakeBridge();
    const display = createSdkDisplay(bridge);
    await display.show(echoPage("Ready"));
    await display.show(echoPage("Last input: tap (#1)"));

    expect(calls.map(([name]) => name)).toEqual(["create", "upgrade"]);
    const created = calls[0]?.[1];
    expect(created?.containerTotalNum).toBe(2);
    expect(created?.textObject).toMatchObject([
      { containerID: 1, containerName: "header", content: "BACKCHANNEL", isEventCapture: 0 },
      { containerID: 2, containerName: "body", content: "Ready", isEventCapture: 1 },
    ]);
    expect(calls[1]?.[1]).toMatchObject({
      containerID: 2,
      containerName: "body",
      content: "Last input: tap (#1)",
    });
    expect(console.log).toHaveBeenLastCalledWith(
      '[backchannel] bridge upgrade id=2 content="Last input: tap (#1)"',
    );
  });

  test("throws when the startup page is rejected", async () => {
    const { bridge } = fakeBridge(StartUpPageCreateResult.invalid);
    await expect(createSdkDisplay(bridge).show(echoPage("Ready"))).rejects.toThrow(
      "createStartUpPageContainer failed with result 1",
    );
  });
});
