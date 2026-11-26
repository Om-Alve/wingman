import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from "@evenrealities/even_hub_sdk";
import { createDisplay, type Display, type DisplayOp } from "./display";
import type { PageSpec } from "./page-spec";

type PageBridge = Pick<
  EvenAppBridge,
  "createStartUpPageContainer" | "rebuildPageContainer" | "textContainerUpgrade"
>;

function toContainers(spec: PageSpec) {
  return {
    containerTotalNum: spec.texts.length,
    textObject: spec.texts.map(
      (box) =>
        new TextContainerProperty({
          containerID: box.id,
          containerName: box.name,
          xPosition: box.x,
          yPosition: box.y,
          width: box.width,
          height: box.height,
          content: box.content,
          isEventCapture: box.id === spec.captureId ? 1 : 0,
          borderWidth: box.border?.width,
          borderColor: box.border?.color,
          borderRadius: box.border?.radius,
          paddingLength: box.padding,
          textColor: box.brightness,
        }),
    ),
  };
}

async function send(bridge: PageBridge, op: DisplayOp, logText: boolean): Promise<string> {
  switch (op.op) {
    case "create": {
      const result = await bridge.createStartUpPageContainer(
        new CreateStartUpPageContainer(toContainers(op.spec)),
      );
      if (result !== StartUpPageCreateResult.success) {
        throw new Error(`createStartUpPageContainer failed with result ${result}`);
      }
      return `create boxes=${op.spec.texts.length}`;
    }
    case "rebuild": {
      const ok = await bridge.rebuildPageContainer(new RebuildPageContainer(toContainers(op.spec)));
      if (!ok) throw new Error("rebuildPageContainer returned false");
      return `rebuild boxes=${op.spec.texts.length}`;
    }
    case "upgrade": {
      const ok = await bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: op.id,
          containerName: op.name,
          content: op.content,
        }),
      );
      if (!ok) throw new Error(`textContainerUpgrade returned false for box ${op.id}`);
      return logText
        ? `upgrade id=${op.id} content=${JSON.stringify(op.content)}`
        : `upgrade id=${op.id} chars=${op.content.length}`;
    }
  }
}

// Lens text carries what the other person said and what the coach suggested, so it reaches the
// console only when logText is set, which the shell does in dev builds.
export function createSdkDisplay(bridge: PageBridge, options: { logText: boolean }): Display {
  return createDisplay(async (op) => {
    const summary = await send(bridge, op, options.logText);
    console.log(`[backchannel] bridge ${summary}`);
  });
}
