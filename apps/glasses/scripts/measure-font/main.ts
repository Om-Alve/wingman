import {
  CreateStartUpPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  waitForEvenAppBridge,
} from "@evenrealities/even_hub_sdk";

// Draws each string scripts/measure-font.mjs hands out in one box that fills the lens, and says
// when it is drawn. The script screenshots the lens in between.
const params = new URLSearchParams(location.search);
const control = params.get("control") ?? "";
const box = { containerID: 1, containerName: "measure" };

const bridge = await waitForEvenAppBridge();
const created = await bridge.createStartUpPageContainer(
  new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [
      new TextContainerProperty({
        ...box,
        xPosition: 0,
        yPosition: 0,
        width: 576,
        height: 288,
        content: "",
        isEventCapture: 1,
      }),
    ],
  }),
);
if (created !== StartUpPageCreateResult.success) throw new Error(`create failed: ${created}`);
console.log(params.get("ready"));

for (;;) {
  const next: { id: number; text: string } | { done: true } = await (
    await fetch(`${control}/next`)
  ).json();
  if ("done" in next) break;
  await bridge.textContainerUpgrade(new TextContainerUpgrade({ ...box, content: next.text }));
  await fetch(`${control}/shown?id=${next.id}`);
}
