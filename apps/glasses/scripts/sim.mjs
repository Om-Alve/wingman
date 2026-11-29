import { spawn } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inflateSync } from "node:zlib";

export const GLASSES_DIR = fileURLToPath(new URL("..", import.meta.url));
export const SIM_DIR = path.join(GLASSES_DIR, ".sim");
export const READY_LINE = "[wingman] ready";

const VITE_BIN = path.join(GLASSES_DIR, "node_modules/vite/bin/vite.js");
const SIMULATOR_BIN = path.join(
  GLASSES_DIR,
  "node_modules/@evenrealities/evenhub-simulator/bin/index.js",
);

/** @typedef {"up" | "down" | "click" | "double_click" | "long_press" | "long_press_release" | "context_menu"} SimAction */
/** @typedef {{ id: number; level: string; message: string; ts: number }} ConsoleEntry */
/** @typedef {{ id: number; ts: number; kind: string; title: string; body: string[]; hint: string }} Lens */
/** @typedef {{ vitePort: number; automationPort: number }} SimPorts */

/**
 * `--path` is the page path and query the simulator loads. `--relay-port` is 0 unless given;
 * only the walks that start a relay read it. `--say` is null unless given. `--trace` is for
 * the demo, which then has its relay write everything said and shown to a file.
 * @returns {SimPorts & { path: string; relayPort: number; say: string | null; trace: boolean }}
 */
export function simArgs() {
  const argv = process.argv.slice(2);
  const { values } = parseArgs({
    // pnpm 11 passes a literal "--" through to the script.
    args: argv[0] === "--" ? argv.slice(1) : argv,
    options: {
      "vite-port": { type: "string", default: "5173" },
      "automation-port": { type: "string", default: "9898" },
      "relay-port": { type: "string", default: "0" },
      path: { type: "string", default: "/" },
      say: { type: "string" },
      trace: { type: "boolean", default: false },
    },
  });
  return {
    vitePort: Number(values["vite-port"]),
    automationPort: Number(values["automation-port"]),
    relayPort: Number(values["relay-port"]),
    path: values.path,
    say: values.say ?? null,
    trace: values.trace,
  };
}

/** @type {Set<() => Promise<void>>} */
const onSignal = new Set();
/** @type {Set<() => Promise<void>>} */
const beforeSignalStops = new Set();
let stopping = false;
let trapped = false;

function trapSignals() {
  if (trapped) return;
  trapped = true;
  // pnpm forwards the terminal's Ctrl-C as a second signal, so the handler stays attached and
  // later signals wait for the first stop instead of killing the script part way through it.
  for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      const each = (/** @type {Set<() => Promise<void>>} */ set) =>
        Promise.all([...set].map((run) => run().catch(() => undefined)));
      void each(beforeSignalStops)
        .then(() => each(onSignal))
        .then(() => process.exit(130));
    });
  }
}

/**
 * Runs `stop` before the script exits on SIGINT, SIGTERM, or SIGHUP, together with every other
 * registered stop, so no process a script started outlives a Ctrl-C.
 * @param {() => Promise<void>} stop
 */
export function stopOnSignal(stop) {
  onSignal.add(stop);
  trapSignals();
}

/**
 * Runs `work` on a signal while every process is still up, before any stop runs, such as a
 * cleanup that needs the relay.
 * @param {() => Promise<void>} work
 */
export function beforeStopOnSignal(work) {
  beforeSignalStops.add(work);
  trapSignals();
}

const SCREEN_LINE = /^\[wingman\] screen (\w+) (\{.*\})$/;

/**
 * Every dispatch logs the screen kind and the three lens boxes after the lens shows them.
 * @param {ConsoleEntry[]} entries
 * @returns {Lens[]}
 */
export function lensLines(entries) {
  return entries.flatMap((entry) => {
    const match = entry.message.match(SCREEN_LINE);
    if (!match) return [];
    const boxes = JSON.parse(match[2] ?? "{}");
    return [
      {
        id: entry.id,
        ts: entry.ts,
        kind: match[1] ?? "",
        title: String(boxes.title ?? "").trim(),
        body: String(boxes.body ?? "").split("\n"),
        hint: String(boxes.hint ?? "").trim(),
      },
    ];
  });
}

/** @param {Lens} lens */
export const describeLens = (lens) =>
  `${lens.kind}: ${lens.title} | ${lens.body.join(" / ")} | ${lens.hint}`;

export const AUDIO_LINE = /^\[wingman\] audio sent (\d+) frames (\d+) bytes$/;
export const NOT_DONE = new Set(["...", "Timed out", "Unavailable"]);

/** @param {ConsoleEntry[]} entries */
export const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[wingman\] bridge (\w+)/)?.[1] ?? []);

/** @param {number} ms */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @template T
 * @param {string} what
 * @param {() => Promise<T | undefined>} probe
 * @param {number} timeoutMs
 * @returns {Promise<T>}
 */
async function waitFor(what, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => undefined);
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
}

/**
 * Spawns a command in its own process group so stop() can kill everything it started,
 * including the native simulator binary that the npm shim runs as a grandchild.
 * @param {string} name
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {{ cwd?: string; logFlags?: "w" | "a" }} [options]
 */
export function spawnGroup(name, args, env, { cwd = GLASSES_DIR, logFlags = "w" } = {}) {
  mkdirSync(SIM_DIR, { recursive: true });
  const log = openSync(path.join(SIM_DIR, `${name}.log`), logFlags);
  const child = spawn(process.execPath, args, {
    cwd,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, ...env },
  });
  const exited = new Promise((resolve) => child.once("exit", () => resolve(name)));
  return { name, child, exited };
}

/** @param {number} pgid */
export function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** @param {number | undefined} pgid */
export async function killGroup(pgid) {
  if (pgid === undefined || !groupAlive(pgid)) return;
  process.kill(-pgid, "SIGTERM");
  const deadline = Date.now() + 5000;
  while (groupAlive(pgid) && Date.now() < deadline) await sleep(100);
  if (groupAlive(pgid)) process.kill(-pgid, "SIGKILL");
  while (groupAlive(pgid)) await sleep(50);
}

/** @param {number} port */
async function portAnswers(port) {
  return fetch(`http://127.0.0.1:${port}/api/ping`).then(
    () => true,
    () => false,
  );
}

/**
 * Starts Vite and the simulator on `path`, waits until the plugin logs READY_LINE, and
 * returns helpers bound to that session. Call stop() in a finally block. `label` keeps the
 * logs of a second session apart from the first.
 * @param {SimPorts & { path?: string; label?: string; timeoutMs?: number }} options
 */
export async function startSim({
  vitePort,
  automationPort,
  path: pagePath = "/",
  label = "",
  timeoutMs = 45_000,
}) {
  mkdirSync(SIM_DIR, { recursive: true });
  if (await portAnswers(automationPort)) {
    throw new Error(`port ${automationPort} already answers; another simulator is running`);
  }
  const appUrl = `http://localhost:${vitePort}`;
  const api = `http://127.0.0.1:${automationPort}/api`;
  /** @type {ReturnType<typeof spawnGroup>[]} */
  const groups = [];

  const stop = async () => {
    await Promise.all(groups.map((group) => killGroup(group.child.pid)));
  };
  stopOnSignal(stop);

  /** @param {Promise<unknown>} work */
  const unlessExited = (work) =>
    Promise.race([
      work,
      ...groups.map((group) =>
        group.exited.then(() => {
          throw new Error(`${group.name} exited early; see ${SIM_DIR}/${group.name}.log`);
        }),
      ),
    ]);

  /** @param {string} route */
  const get = async (route) => {
    const response = await fetch(`${api}${route}`);
    if (!response.ok) throw new Error(`GET ${route} returned ${response.status}`);
    return response;
  };

  /**
   * Entries with an id above sinceId, or every entry when sinceId is omitted.
   * @param {number} [sinceId]
   * @returns {Promise<{ entries: ConsoleEntry[]; total: number }>}
   */
  const consolePage = async (sinceId) =>
    (await get(sinceId === undefined ? "/console" : `/console?since_id=${sinceId}`)).json();

  try {
    groups.push(
      spawnGroup(`vite${label}`, [VITE_BIN, "--port", String(vitePort), "--strictPort"], {}),
    );
    await unlessExited(
      waitFor(
        `Vite on ${appUrl}`,
        async () => ((await fetch(appUrl)).ok ? true : undefined),
        timeoutMs,
      ),
    );
    groups.push(
      spawnGroup(
        `simulator${label}`,
        [SIMULATOR_BIN, `${appUrl}${pagePath}`, "--automation-port", String(automationPort)],
        {
          RUST_LOG: "debug",
        },
      ),
    );
    await unlessExited(
      waitFor(
        "the simulator automation port",
        async () => ((await (await get("/ping")).text()).trim() === "pong" ? true : undefined),
        timeoutMs,
      ),
    );
    await unlessExited(
      waitFor(
        `the "${READY_LINE}" console line`,
        async () =>
          (await consolePage()).entries.some((entry) => entry.message === READY_LINE)
            ? true
            : undefined,
        timeoutMs,
      ),
    );
  } catch (error) {
    await stop();
    throw error;
  }

  /** @type {SimAction[]} */
  const inputsSent = [];

  return {
    appUrl,
    /** Process group ids of Vite and the simulator, which stop() kills. */
    pids: groups.map((group) => group.child.pid ?? -1),
    exited: Promise.race(groups.map((group) => group.exited)),
    stop,
    consolePage,
    /** @returns {Promise<ConsoleEntry[]>} */
    consoleEntries: async () => (await consolePage()).entries,
    /** Every action posted to the automation port so far, in order. */
    inputsSent: () => [...inputsSent],
    /** @param {SimAction} action */
    input: async (action) => {
      inputsSent.push(action);
      const response = await fetch(`${api}/input`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await response.text();
      if (!response.ok) throw new Error(`input ${action} returned ${response.status}: ${body}`);
    },
    /** @param {string} [file] a path under SIM_DIR, or absolute */
    screenshot: async (file) => {
      const png = Buffer.from(await (await get("/screenshot/glasses")).arrayBuffer());
      if (file) writeFileSync(path.resolve(SIM_DIR, file), png);
      return png;
    },
    /** @param {string} [file] */
    webviewScreenshot: async (file) => {
      const png = Buffer.from(await (await get("/screenshot/webview")).arrayBuffer());
      if (file) writeFileSync(path.resolve(SIM_DIR, file), png);
      return png;
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof startSim>>} Sim */

/** Prints one PASS or FAIL line per check and counts the failures. */
export function createChecks() {
  let failures = 0;
  return {
    /**
     * @param {string} name
     * @param {boolean} ok
     * @param {string} detail
     */
    check(name, ok, detail) {
      if (!ok) failures++;
      console.log(`${ok ? "PASS" : "FAIL"} ${name} (${detail})`);
    },
    failures: () => failures,
  };
}

/**
 * Waits for a screen line after `sinceId` that satisfies `done`. A negative `sinceId`
 * searches the whole console.
 * @param {Sim} sim
 * @param {number} sinceId
 * @param {(lens: Lens) => boolean} done
 * @param {number} [timeoutMs]
 * @returns {Promise<Lens>}
 */
export async function waitForLens(sim, sinceId, done, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const seen = lensLines((await sim.consolePage(sinceId < 0 ? undefined : sinceId)).entries);
    const lens = seen.find(done);
    if (lens) return lens;
    if (Date.now() > deadline) {
      const last = seen.at(-1);
      throw new Error(
        `no matching screen within ${timeoutMs} ms; last ${last ? describeLens(last) : "nothing"}`,
      );
    }
    await sleep(100);
  }
}

/**
 * Sends each action and waits for the screen line it produces.
 * @param {Sim} sim
 * @param {number} sinceId
 * @param {SimAction[]} actions
 * @returns {Promise<Lens>}
 */
export async function gesture(sim, sinceId, actions) {
  let lastId = sinceId;
  /** @type {Lens | undefined} */
  let lens;
  for (const action of actions) {
    await sim.input(action);
    lens = await waitForLens(sim, lastId, () => true);
    lastId = lens.id;
  }
  if (lens === undefined) throw new Error("no actions");
  return lens;
}

/**
 * Saves the settled lens under SIM_DIR. `stableMs` caps the wait for a lens that keeps
 * redrawing, such as the countdown.
 * @param {Sim} sim
 * @param {string} file
 * @param {number} [stableMs]
 */
export async function shoot(sim, file, stableMs) {
  const png = await waitForStableLens(sim, stableMs);
  writeFileSync(path.join(SIM_DIR, file), png);
  return png;
}

/**
 * @param {Sim} sim
 * @param {Buffer} before
 * @param {number} [timeoutMs]
 * @returns {Promise<Buffer>} the settled lens once it differs from `before`, or the last frame taken
 */
export async function waitForLensChange(sim, before, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let latest = await sim.screenshot();
  while (samePixels(before, latest) && Date.now() < deadline) {
    await sleep(150);
    latest = await sim.screenshot();
  }
  // Scrolls animate a bounce, so wait for two identical frames before returning.
  let settled = latest;
  do {
    latest = settled;
    await sleep(250);
    settled = await sim.screenshot();
  } while (!samePixels(latest, settled) && Date.now() < deadline);
  return settled;
}

/**
 * @param {Sim} sim
 * @param {number} [timeoutMs]
 * @returns {Promise<Buffer>} the lens once two frames in a row are identical, or the last frame taken
 */
export async function waitForStableLens(sim, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let previous = await sim.screenshot();
  for (;;) {
    await sleep(250);
    const next = await sim.screenshot();
    if (samePixels(previous, next) || Date.now() > deadline) return next;
    previous = next;
  }
}

/**
 * Decodes an 8-bit, non-interlaced RGBA PNG, which is what the simulator returns.
 * @param {Buffer} png
 * @returns {{ width: number; height: number; rgba: Buffer }}
 */
export function decodeRgbaPng(png) {
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("not a PNG");
  }
  let width = 0;
  let height = 0;
  /** @type {Buffer[]} */
  const idat = [];
  for (let offset = 8; offset < png.length; ) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [bitDepth, colorType, , , interlace] = data.subarray(8, 13);
      if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error(
          `unsupported PNG: depth ${bitDepth}, color ${colorType}, interlace ${interlace}`,
        );
      }
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  const bpp = 4;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (rgba[out + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (rgba[out + x - stride] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (rgba[out + x - stride - bpp] ?? 0) : 0;
      const value = line[x] ?? 0;
      let predicted = 0;
      if (filter === 1) predicted = a;
      else if (filter === 2) predicted = b;
      else if (filter === 3) predicted = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) {
        throw new Error(`bad PNG filter ${filter} on row ${y}`);
      }
      rgba[out + x] = (value + predicted) & 0xff;
    }
  }
  return { width, height, rgba };
}

/**
 * The lens stores brightness in alpha, so a lit pixel is one with alpha above zero.
 * @param {Buffer} png
 */
export function litPixelCount(png) {
  const { rgba } = decodeRgbaPng(png);
  let lit = 0;
  for (let i = 3; i < rgba.length; i += 4) if ((rgba[i] ?? 0) > 0) lit++;
  return lit;
}

/**
 * @param {Buffer} a
 * @param {Buffer} b
 */
export function samePixels(a, b) {
  return decodeRgbaPng(a).rgba.equals(decodeRgbaPng(b).rgba);
}
