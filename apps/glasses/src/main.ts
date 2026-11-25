import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import type { PageSpec } from "./display/page-spec";
import { createSdkDisplay } from "./display/sdk-display";
import { echoPage, lastInputText, READY_TEXT } from "./echo-page";
import { toInput } from "./input/input";

function mirror(spec: PageSpec, status: string): void {
  const lens = document.querySelector("#lens");
  const statusLine = document.querySelector("#status");
  if (lens) lens.textContent = spec.texts.map((box) => `[${box.name}] ${box.content}`).join("\n");
  if (statusLine) statusLine.textContent = status;
}

async function main(): Promise<void> {
  const initial = echoPage(READY_TEXT);
  mirror(initial, "Waiting for the Even App bridge.");

  const bridge = await waitForEvenAppBridge();
  const display = createSdkDisplay(bridge);
  let count = 0;

  const show = async (spec: PageSpec) => {
    await display.show(spec);
    mirror(spec, "On the lens.");
  };

  bridge.onEvenHubEvent((event) => {
    if (event.audioEvent) return;
    console.log(`[backchannel] event ${JSON.stringify(event)}`);
    const input = toInput(event);
    if (input === null) return;
    count += 1;
    const shown = show(echoPage(lastInputText(input.type, count)));
    if (input.type === "double_tap") void shown.then(() => bridge.shutDownPageContainer(1));
  });

  await show(initial);
  console.log("[backchannel] ready");
}

void main();
