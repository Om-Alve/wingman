import { type ClientMessage, PROTOCOL_VERSION } from "@backchannel/shared";
import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { type AppEvent, type Effect, reduce } from "./app/reduce";
import { render } from "./app/render";
import { initialState } from "./app/state";
import { diffPage, type PageSpec } from "./display/page-spec";
import { createSdkDisplay } from "./display/sdk-display";
import { toInput } from "./input/input";
import { createFixtureLink } from "./relay/fixture-link";

const TICK_MS = 250;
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
  let shown = render(state);
  mirror(shown, "Waiting for the Even App bridge.");

  const bridge = await waitForEvenAppBridge();
  const display = createSdkDisplay(bridge);
  const link = createFixtureLink({ now: () => new Date(), delayMs: FIXTURE_DELAY_MS });

  const send = (message: ClientMessage) => {
    console.log(`[backchannel] send ${message.type}`);
    link.send(message);
  };

  const perform = (effect: Effect) => {
    switch (effect.type) {
      case "send":
        send(effect.message);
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
    if (diffPage(shown, spec).kind !== "none") {
      shown = spec;
      const kind = state.screen.kind;
      mirror(spec, "On the lens.");
      void display
        .show(spec)
        .then(() => console.log(`[backchannel] screen ${kind} ${JSON.stringify(lensText(spec))}`));
    }
    for (const effect of step.effects) perform(effect);
  };

  link.onMessage((message) => dispatch({ type: "server", message }));
  bridge.onEvenHubEvent((event) => {
    if (event.audioEvent) return;
    console.log(`[backchannel] event ${JSON.stringify(event)}`);
    const input = toInput(event);
    if (input !== null) dispatch({ type: "input", input: input.type, atMs: Date.now() });
  });

  const form = document.querySelector<HTMLFormElement>("#typed");
  const field = document.querySelector<HTMLInputElement>("#typed-text");
  if (form && field && import.meta.env.DEV) {
    form.hidden = false;
    form.addEventListener("submit", (submit) => {
      submit.preventDefault();
      const text = field.value.trim();
      if (text !== "") send({ type: "utterance", text });
      field.value = "";
    });
  }

  await display.show(shown);
  mirror(shown, "On the lens.");
  console.log("[backchannel] ready");
  send({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" });
  setInterval(() => dispatch({ type: "tick", nowMs: Date.now() }), TICK_MS);
}

void main();
