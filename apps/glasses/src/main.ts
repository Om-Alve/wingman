import { PROTOCOL_VERSION } from "@backchannel/shared";
import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { type AppEvent, type Effect, reduce } from "./app/reduce";
import { render } from "./app/render";
import { initialState } from "./app/state";
import type { PageSpec } from "./display/page-spec";
import { createSdkDisplay } from "./display/sdk-display";
import { toInput } from "./input/input";
import { createFixtureLink } from "./relay/fixture-link";

const TICK_MS = 30_000;
const FIXTURE_DELAY_MS = 400;

function lensText(spec: PageSpec): Record<string, string> {
  return Object.fromEntries(spec.texts.map((box) => [box.name, box.content]));
}

function mirror(spec: PageSpec, status: string): void {
  const lens = document.querySelector("#lens");
  const statusLine = document.querySelector("#status");
  if (lens) lens.textContent = spec.texts.map((box) => `[${box.name}] ${box.content}`).join("\n");
  if (statusLine) statusLine.textContent = status;
}

async function main(): Promise<void> {
  let state = initialState(Date.now());
  mirror(render(state), "Waiting for the Even App bridge.");

  const bridge = await waitForEvenAppBridge();
  const display = createSdkDisplay(bridge);
  const link = createFixtureLink({ now: () => new Date(), delayMs: FIXTURE_DELAY_MS });

  const perform = (effect: Effect) => {
    switch (effect.type) {
      case "send":
        link.send(effect.message);
        return;
      case "mic":
        void bridge.audioControl(effect.open);
        return;
      case "exit":
        void bridge.shutDownPageContainer(1);
        return;
    }
  };

  const dispatch = (event: AppEvent) => {
    const step = reduce(state, event);
    state = step.state;
    const spec = render(state);
    const kind = state.screen.kind;
    mirror(spec, "On the lens.");
    void display
      .show(spec)
      .then(() => console.log(`[backchannel] screen ${kind} ${JSON.stringify(lensText(spec))}`));
    for (const effect of step.effects) perform(effect);
  };

  link.onMessage((message) => dispatch({ type: "server", message }));
  bridge.onEvenHubEvent((event) => {
    if (event.audioEvent) return;
    console.log(`[backchannel] event ${JSON.stringify(event)}`);
    const input = toInput(event);
    if (input !== null) dispatch({ type: "input", input: input.type });
  });

  const form = document.querySelector<HTMLFormElement>("#typed");
  const field = document.querySelector<HTMLInputElement>("#typed-text");
  if (form && field && import.meta.env.DEV) {
    form.hidden = false;
    form.addEventListener("submit", (submit) => {
      submit.preventDefault();
      const text = field.value.trim();
      if (text !== "") link.send({ type: "utterance", text });
      field.value = "";
    });
  }

  const first = render(state);
  await display.show(first);
  mirror(first, "On the lens.");
  console.log("[backchannel] ready");
  link.send({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" });
  setInterval(() => dispatch({ type: "tick", nowMs: Date.now() }), TICK_MS);
}

void main();
