import { type ClientMessage, PROTOCOL_VERSION, speakerRoleOf } from "@backchannel/shared";
import { waitForEvenAppBridge } from "@evenrealities/even_hub_sdk";
import { devSay, sayOnLink } from "./app/dev-say";
import { linkStatusText } from "./app/phone";
import { type AppEvent, type Effect, reduce } from "./app/reduce";
import { render } from "./app/render";
import { readyRows, stagingRow } from "./app/staging";
import {
  type AppState,
  initialState,
  type LinkStatus,
  outgoingFrame,
  shouldForwardAudio,
} from "./app/state";
import { diffPage, type PageSpec } from "./display/page-spec";
import { screenLogLine } from "./display/screen-log";
import { createSdkDisplay } from "./display/sdk-display";
import { toInput } from "./input/input";
import {
  type FetchLike,
  forgetPairing,
  loadPairing,
  loadRadar,
  type Pairing,
  pairWithCode,
  savePairing,
  saveRadar,
} from "./pairing/pairing";
import { createBridgeStore, type KeyValueStore } from "./pairing/store";
import { createFixtureLink } from "./relay/fixture-link";
import { createWsLink } from "./relay/ws-link";

const TICK_MS = 250;
const FIXTURE_DELAY_MS = 400;
const DEFAULT_RELAY_URL = import.meta.env.VITE_RELAY_URL || "http://localhost:8787";
const SAMPLE_STATUS = "Playing a sample conversation. Pair to use your own relay.";

type Connection = {
  send(message: ClientMessage): void;
  sendAudio(pcm: Uint8Array): void;
  reconnectNow(): void;
  close(): void;
};

const NO_CONNECTION: Connection = {
  send: (message) => console.log(`[backchannel] drop ${message.type} (not paired)`),
  sendAudio: () => {},
  reconnectNow: () => {},
  close: () => {},
};

const browserFetch: FetchLike = (url, init) => fetch(url, init);

function lensText(spec: PageSpec): Record<string, string> {
  return Object.fromEntries(spec.texts.map((box) => [box.name, box.content]));
}

function logScreen(state: AppState, spec: PageSpec): void {
  console.log(screenLogLine(state.screen.kind, lensText(spec), import.meta.env.DEV));
}

// The phone shows the lens as the glasses draw it, so the wearer can check it at a glance.
function mirror(spec: PageSpec): void {
  for (const [name, content] of Object.entries(lensText(spec))) {
    const box = document.querySelector(`#lens-${name}`);
    if (box) box.textContent = content;
  }
}

function showStatus(text: string): void {
  const statusLine = document.querySelector("#status");
  if (statusLine) statusLine.textContent = text;
}

function listItem(lines: ReadonlyArray<readonly [string, string]>): HTMLLIElement {
  const item = document.createElement("li");
  for (const [className, text] of lines) {
    const line = document.createElement("div");
    line.className = className;
    line.textContent = text;
    item.append(line);
  }
  return item;
}

// The phone's Prepare a brief panel. Relay text only ever goes in as textContent.
function showStaging(state: AppState): void {
  const panel = document.querySelector<HTMLElement>("#stage");
  const stageList = document.querySelector("#stage-list");
  const readyList = document.querySelector("#ready-list");
  const readyEmpty = document.querySelector<HTMLElement>("#ready-empty");
  if (!panel || !stageList || !readyList || !readyEmpty) return;
  showStatus(linkStatusText(state.link));
  panel.hidden = state.link === "unpaired";
  stageList.replaceChildren(
    ...state.staging.map(stagingRow).map((row) =>
      listItem([
        ["said", `"${row.text}"`],
        [row.tone, row.status],
      ]),
    ),
  );
  const ready = readyRows(state.radar);
  readyList.replaceChildren(
    ...ready.map((row) =>
      listItem([
        ["identity", row.identity],
        ["said", row.goal],
      ]),
    ),
  );
  readyEmpty.hidden = ready.length > 0;
}

// Paired, the section is one line and Unpair. Unpaired, it is the form, and it moves first.
function showPairing(text: string, paired: boolean): void {
  const status = document.querySelector("#pair-status");
  const section = document.querySelector("#pairing");
  for (const [selector, hidden] of [
    ["#pair-fields", paired],
    ["#pair-help", paired],
    ["#unpair", !paired],
  ] as const) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element) element.hidden = hidden;
  }
  if (status) status.textContent = text;
  section?.classList.toggle("unpaired", !paired);
}

// Dev builds accept ?relayUrl=<url>&code=<code> so a script can pair without typing.
async function devPair(params: URLSearchParams, store: KeyValueStore): Promise<void> {
  const relayUrl = params.get("relayUrl");
  const code = params.get("code");
  if (relayUrl === null || code === null) return;
  const result = await pairWithCode(relayUrl, code, browserFetch);
  if (!result.ok) {
    console.warn(`[backchannel] dev pairing failed: ${result.message}`);
    return;
  }
  await savePairing(store, { relayUrl: result.relayUrl, deviceToken: result.deviceToken });
  console.log(`[backchannel] paired with ${result.relayUrl}`);
}

// ?relay=fixture&script=<n> starts the fixture's audio script at line n, so a walk can skip ahead.
// &meeting=none plays a day with no meeting coming up.
function fixtureScriptStart(params: URLSearchParams): number {
  const start = Number(params.get("script") ?? "0");
  return Number.isInteger(start) && start >= 0 ? start : 0;
}

async function main(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const fixture = params.get("relay") === "fixture";
  mirror(render(initialState(Date.now(), "connecting")));
  showStatus("Waiting for the Even app.");

  const bridge = await waitForEvenAppBridge();
  const display = createSdkDisplay(bridge, { logText: import.meta.env.DEV });
  const store = createBridgeStore(bridge, window.localStorage);

  if (!fixture && import.meta.env.DEV) await devPair(params, store);
  const pairing = fixture ? null : await loadPairing(store);
  const cached = pairing === null ? null : await loadRadar(store);

  const startLink: LinkStatus = fixture ? "fixture" : pairing === null ? "unpaired" : "connecting";
  let state: AppState = initialState(Date.now(), startLink);
  if (cached !== null) {
    state = reduce(state, { type: "server", message: { type: "snapshot", radar: cached } }).state;
  }
  let shown = render(state);
  let connection = NO_CONNECTION;
  let audioSent = { frames: 0, bytes: 0 };
  // Frames per speakerRole value as the SDK delivered it, logged when a conversation ends.
  let rolesSeen: Record<string, number> = {};
  let say = devSay(params, import.meta.env.DEV);
  let devStage = devSay(params, import.meta.env.DEV, "stage");
  let stagesSent = 0;

  const openMic = async () => {
    const opened = await bridge.audioControl(true).catch((error: unknown) => {
      console.warn(`[backchannel] audioControl(true) failed: ${String(error)}`);
      return false;
    });
    console.log(`[backchannel] mic open ${opened}`);
    if (!opened) dispatch({ type: "mic_failed" });
  };

  const perform = (effect: Effect) => {
    switch (effect.type) {
      case "send":
        connection.send(effect.message);
        return;
      case "reconnect":
        connection.reconnectNow();
        return;
      case "mic":
        if (effect.open) void openMic();
        else void bridge.audioControl(false);
        return;
      case "exit":
        void bridge.shutDownPageContainer(1);
        return;
      case "sample":
        startSample();
        return;
    }
  };

  const dispatch = (event: AppEvent) => {
    // A recording and a live conversation both end when the gate closes.
    const wasForwarding = shouldForwardAudio(state);
    const wasLive = state.screen.kind === "live";
    const previous = state;
    const step = reduce(state, event);
    state = step.state;
    if (wasForwarding && !shouldForwardAudio(state)) {
      console.log(`[backchannel] audio sent ${audioSent.frames} frames ${audioSent.bytes} bytes`);
      if (wasLive) console.log(`[backchannel] speaker roles ${JSON.stringify(rolesSeen)}`);
      audioSent = { frames: 0, bytes: 0 };
      rolesSeen = {};
    }
    // Ticks run every 250 ms, so the panel is drawn only when what it shows changed.
    const { staging, radar, link } = previous;
    if (state.staging !== staging || state.radar !== radar || state.link !== link) {
      showStaging(state);
    }
    const spec = render(state);
    if (diffPage(shown, spec).kind !== "none") {
      shown = spec;
      const showing = state;
      mirror(spec);
      void display.show(spec).then((drawn) => {
        if (drawn) logScreen(showing, spec);
      });
    }
    for (const effect of step.effects) perform(effect);
  };

  const sendTyped = (text: string) => connection.send({ type: "utterance", text });

  const stageTyped = (text: string) => {
    stagesSent += 1;
    dispatch({ type: "stage", stageId: `stage-${Date.now().toString(36)}-${stagesSent}`, text });
  };

  const sayWhenReady = (link: LinkStatus) => {
    const step = sayOnLink(say, link);
    say = step.say;
    if (step.send !== null) sendTyped(step.send);
    const staged = sayOnLink(devStage, link);
    devStage = staged.say;
    if (staged.send !== null) stageTyped(staged.send);
  };

  const connectFixture = (): Connection => {
    const link = createFixtureLink({
      now: () => new Date(),
      delayMs: FIXTURE_DELAY_MS,
      audioScriptStart: fixtureScriptStart(params),
      meeting: params.get("meeting") !== "none",
    });
    let open = true;
    link.onMessage((message) => {
      if (!open) return;
      console.log(`[backchannel] receive ${message.type}`);
      dispatch({ type: "server", message });
    });
    return {
      send: (message) => {
        console.log(`[backchannel] send ${message.type}`);
        link.send(message);
      },
      sendAudio: (pcm) => link.sendAudio(pcm),
      reconnectNow: () => {},
      close: () => {
        open = false;
      },
    };
  };

  const connectRelay = (paired: Pairing): Connection => {
    const link = createWsLink({
      relayUrl: paired.relayUrl,
      deviceToken: paired.deviceToken,
      onStatus: (status) => {
        console.log(`[backchannel] link ${status}`);
        if (status === "unpaired") {
          connection = NO_CONNECTION;
          showPairing("Not paired. The relay no longer accepts this device.", false);
          void forgetPairing(store);
        }
        dispatch({ type: "link", status });
        sayWhenReady(status);
      },
    });
    link.onMessage((message) => {
      console.log(`[backchannel] receive ${message.type}`);
      if (message.type === "snapshot") void saveRadar(store, message.radar);
      dispatch({ type: "server", message });
    });
    return link;
  };

  // The sample plays until the plugin closes or the phone pairs, which replaces the connection.
  const startSample = () => {
    connection.close();
    connection = connectFixture();
    showPairing(SAMPLE_STATUS, false);
    dispatch({ type: "link", status: "fixture" });
    connection.send({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" });
  };

  const pairForm = document.querySelector<HTMLFormElement>("#pair-form");
  const urlField = document.querySelector<HTMLInputElement>("#relay-url");
  const codeField = document.querySelector<HTMLInputElement>("#pair-code");
  const unpairButton = document.querySelector<HTMLButtonElement>("#unpair");
  const sampleButton = document.querySelector<HTMLButtonElement>("#try-sample");
  sampleButton?.addEventListener("click", startSample);
  if (pairForm && urlField && codeField && unpairButton) {
    urlField.value = pairing?.relayUrl ?? DEFAULT_RELAY_URL;
    if (fixture) showPairing(SAMPLE_STATUS, false);
    else if (pairing === null) showPairing("Not paired", false);
    else showPairing(`Paired with ${pairing.relayUrl}`, true);

    const pair = async () => {
      showPairing("Pairing...", false);
      const result = await pairWithCode(urlField.value, codeField.value, browserFetch);
      if (!result.ok) {
        showPairing(result.message, false);
        return;
      }
      const paired = { relayUrl: result.relayUrl, deviceToken: result.deviceToken };
      await savePairing(store, paired);
      codeField.value = "";
      urlField.value = paired.relayUrl;
      showPairing(`Paired with ${paired.relayUrl}`, true);
      connection.close();
      connection = connectRelay(paired);
    };
    pairForm.addEventListener("submit", (submit) => {
      submit.preventDefault();
      void pair().catch((error: unknown) => showPairing(String(error), false));
    });

    const unpair = async () => {
      connection.close();
      connection = NO_CONNECTION;
      await forgetPairing(store);
      showPairing("Not paired", false);
      dispatch({ type: "link", status: "unpaired" });
    };
    unpairButton.addEventListener("click", () => {
      void unpair().catch((error: unknown) => showPairing(String(error), false));
    });
  }

  const stageForm = document.querySelector<HTMLFormElement>("#stage-form");
  const stageField = document.querySelector<HTMLInputElement>("#stage-text");
  if (stageForm && stageField) {
    stageForm.addEventListener("submit", (submit) => {
      submit.preventDefault();
      if (stageField.value.trim() === "") return;
      stageTyped(stageField.value);
      stageField.value = "";
    });
  }

  const typedForm = document.querySelector<HTMLFormElement>("#typed");
  const typedField = document.querySelector<HTMLInputElement>("#typed-text");
  if (typedForm && typedField && import.meta.env.DEV) {
    typedForm.hidden = false;
    typedForm.addEventListener("submit", (submit) => {
      submit.preventDefault();
      const text = typedField.value.trim();
      if (text !== "") sendTyped(text);
      typedField.value = "";
    });
  }

  bridge.onEvenHubEvent((event) => {
    if (event.audioEvent) {
      const { audioPcm: pcm, speakerRole } = event.audioEvent;
      const frame = outgoingFrame(state, pcm, speakerRoleOf(speakerRole));
      if (frame === null) return;
      connection.sendAudio(frame);
      audioSent = { frames: audioSent.frames + 1, bytes: audioSent.bytes + pcm.byteLength };
      const seen = String(speakerRole);
      rolesSeen = { ...rolesSeen, [seen]: (rolesSeen[seen] ?? 0) + 1 };
      return;
    }
    const input = toInput(event);
    if (input === null) {
      console.log(`[backchannel] ignored event ${JSON.stringify(event)}`);
      return;
    }
    console.log(`[backchannel] event ${JSON.stringify(event)}`);
    dispatch({ type: "input", input: input.type, atMs: Date.now() });
  });

  await display.show(shown);
  logScreen(state, shown);
  mirror(shown);
  showStaging(state);
  console.log("[backchannel] ready");
  if (fixture) {
    startSample();
    sayWhenReady(state.link);
  } else if (pairing !== null) {
    connection = connectRelay(pairing);
  }
  setInterval(() => dispatch({ type: "tick", nowMs: Date.now() }), TICK_MS);
}

void main();
