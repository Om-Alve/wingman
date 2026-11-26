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

/** @typedef {import("./sim.mjs").Sim} Sim */

const DEFAULT_RELAY_PORT = 8787;
// The radar shows this hint only once the link is online.
const RADAR_HINT = "Tap open  Hold speak  2xTap exit";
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
const dataDir = mkdtempSync(path.join(tmpdir(), "backchannel-demo-"));

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;

const stopAll = async () => {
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
  });
  const pagePath = await autoPairPath(relay.base);
  sim = await startSim({ vitePort, automationPort, path: pagePath, label: "-demo" });
  await waitForLens(
    sim,
    -1,
    (line) => line.kind === "radar" && line.hint === RADAR_HINT,
    ONLINE_MS,
  );
  // The relay's snapshot lands right after the link goes online.
  await waitForStableLens(sim);

  const modes = Object.entries(adapterModes(relay.startup));
  const named = (/** @type {string} */ mode) =>
    modes.flatMap(([port, seen]) => (seen === mode ? [port] : [])).join(", ") || "none";
  console.log(
    [
      "",
      "Backchannel is running in the simulator, paired with a local relay.",
      `Live adapters: ${named("live")}.`,
      `Fake adapters: ${named("fake")}.`,
      "",
      "Try this:",
      `1. Press Long Press in the simulator, say a person, a company, and a goal, such as "${SUGGESTION}", then press Long Press Release.`,
      "2. When the brief opens, scroll Down and Up through its four pages.",
      "3. Click to start a conversation.",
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
