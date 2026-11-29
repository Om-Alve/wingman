import {
  type CreateStartUpPageContainer,
  type RebuildPageContainer,
  StartUpPageCreateResult,
  type TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import { describe, expect, test, vi } from "vitest";
import type { PageSpec } from "./page-spec";
import { createSdkDisplay } from "./sdk-display";

function page(body: string): PageSpec {
  return {
    captureId: 2,
    texts: [
      { id: 1, name: "header", x: 0, y: 0, width: 576, height: 48, content: "BACKCHANNEL" },
      { id: 2, name: "body", x: 0, y: 48, width: 576, height: 240, content: body },
    ],
  };
}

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
  test("without logText an upgrade logs the box and a length, never the text", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { bridge } = fakeBridge();
    const display = createSdkDisplay(bridge, { logText: false });
    await display.show(page("Ready"));
    await display.show(page("Them: What have you built?"));

    expect(console.log).toHaveBeenLastCalledWith("[backchannel] bridge upgrade id=2 chars=26");
  });

  test("creates the page, then sends a content change as a text upgrade", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { bridge, calls } = fakeBridge();
    const display = createSdkDisplay(bridge, { logText: true });
    await display.show(page("Ready"));
    await display.show(page("Last input: tap (#1)"));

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

  test("a box's brightness is its textColor, and a box without one keeps the default", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { bridge, calls } = fakeBridge();
    const spec = page("Ready");
    const dimmed: PageSpec = {
      ...spec,
      texts: spec.texts.map((box) => (box.id === 1 ? { ...box, brightness: 2 } : box)),
    };
    await createSdkDisplay(bridge, { logText: false }).show(dimmed);
    const created = calls[0]?.[1]?.textObject as Array<Record<string, unknown>>;
    expect(created.map((box) => box.textColor)).toEqual([2, undefined]);
  });

  test("throws when the startup page is rejected", async () => {
    const { bridge } = fakeBridge(StartUpPageCreateResult.invalid);
    await expect(createSdkDisplay(bridge, { logText: true }).show(page("Ready"))).rejects.toThrow(
      "createStartUpPageContainer failed with result 1",
    );
  });
});
