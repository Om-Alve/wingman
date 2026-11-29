import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterModes, autoPairPath, sparePort, startRelay } from "./relay-process.mjs";
import {
  SIM_DIR,
  simArgs,
  startSim,
  stopOnSignal,
  waitForLens,
  waitForStableLens,
} from "./sim.mjs";
import { deepgramKey, readStandIn, renderVoices, startStandIn } from "./stand-in.mjs";

/** @typedef {import("./sim.mjs").Sim} Sim */

const DEFAULT_RELAY_PORT = 8787;
const DEFAULT_STAND_IN_PORT = 8770;
// Home shows a hint that starts with these two gestures only once the link is online.
const HOME_HINT = "Hold speak  Tap live";
// How far past the asked-for port to look for a free one.
const PORT_SPAN = 20;
const ONLINE_MS = 30_000;
const SUGGESTION = "Tim Cook from Apple, I want an internship";

/**
 * The asked-for port when it is free, else the next free one, saying so.
 * @param {string} what
 * @param {number} wanted
 */
async function freePort(what, wanted) {
  const port = await sparePort({ first: wanted, last: wanted + PORT_SPAN });
  if (port !== wanted) console.log(`Port ${wanted} for the ${what} is taken; using ${port}.`);
  return port;
}

const args = simArgs();
const relayPort = await freePort("relay", args.relayPort || DEFAULT_RELAY_PORT);
const vitePort = await freePort("plugin", args.vitePort);
const automationPort = await freePort("simulator automation", args.automationPort);
const dataDir = mkdtempSync(path.join(tmpdir(), "wingman-demo-"));
// One file per run, named by when the run began.
const traceFile = args.trace
  ? path.join(
      SIM_DIR,
      "traces",
      `${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.jsonl`,
    )
  : null;

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;
/** @type {Awaited<ReturnType<typeof startStandIn>> | null} */
let standInPage = null;

const stopAll = async () => {
  await standInPage?.stop();
  await sim?.stop();
  await relay?.stop();
  rmSync(dataDir, { recursive: true, force: true });
};
let interrupted = false;
stopOnSignal(async () => {
  interrupted = true;
  console.log("\nStopping the relay, the plugin, and the simulator.");
  await stopAll();
});

try {
  console.log("Starting the relay, the plugin, and the simulator...");
  relay = await startRelay({
    port: relayPort,
    databasePath: path.join(dataDir, "relay.db"),
    logName: "demo-relay",
    adapters: "env",
    env: traceFile === null ? {} : { TRACE_FILE: traceFile },
  });
  const pagePath = await autoPairPath(relay.base);
  sim = await startSim({ vitePort, automationPort, path: pagePath, label: "-demo" });
  await waitForLens(
    sim,
    -1,
    (line) => line.kind === "home" && line.hint.startsWith(HOME_HINT),
    ONLINE_MS,
  );
  // The relay's snapshot lands right after the link goes online.
  await waitForStableLens(sim);

  const standIn = readStandIn();
  const voiceDir = path.join(SIM_DIR, "stand-in");
  const unvoiced = await renderVoices({ standIn, dir: voiceDir, apiKey: deepgramKey() });
  const standInPort = await freePort("stand-in page", DEFAULT_STAND_IN_PORT);
  standInPage = await startStandIn({ port: standInPort, standIn, dir: voiceDir });

  const modes = Object.entries(adapterModes(relay.startup));
  const named = (/** @type {string} */ mode) =>
    modes.flatMap(([port, seen]) => (seen === mode ? [port] : [])).join(", ") || "none";
  console.log(
    [
      "",
      "Wingman is running in the simulator, paired with a local relay.",
      `Live adapters: ${named("live")}.`,
      `Fake adapters: ${named("fake")}.`,
      "",
      "Try this:",
      `1. Press Long Press in the simulator, say a person, a company, and a goal, such as "${SUGGESTION}", then press Long Press Release.`,
      "2. When the brief opens, scroll Down and Up through its pages.",
      "3. Click to start a conversation with that brief.",
      "",
      `To talk to someone while alone, open ${standInPage.url} in a browser. Space or a click`,
      `says ${standIn.name}'s next line. Play it through speakers, not headphones, so the microphone hears it.`,
      ...(unvoiced === null
        ? []
        : [`Some lines use the browser's voice, because no voice was rendered: ${unvoiced}.`]),
      "",
      ...(traceFile === null
        ? []
        : [
            `Trace on. Everything said, decided, and shown is written, with the words, to ${traceFile}.`,
            "It holds the other person's words. Delete it when the bug is found.",
            "",
          ]),
      "On the first screen, Click starts a conversation with no brief. Double Click twice to end one.",
      "A brief that is ready shows there as a line: scroll Down to it and Click to open it.",
      "",
      `Relay ${relay.base}, plugin ${sim.appUrl}, logs in ${SIM_DIR}.`,
      "Stop with Ctrl-C, or close the simulator window.",
    ].join("\n"),
  );

  const gone = await Promise.race([sim.exited, relay.exited.then(() => "relay")]);
  if (!interrupted) console.log(`\nThe ${gone} process exited. Stopping the rest.`);
} catch (error) {
  console.error(`The demo did not start: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await stopAll();
}
