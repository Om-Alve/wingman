import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  litPixelCount,
  portsFromArgs,
  SIM_DIR,
  samePixels,
  startSim,
  waitForLensChange,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").SimAction} SimAction */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */

/** @type {Array<{ file: string; actions: SimAction[]; expect: string[] }>} */
const STEPS = [
  { file: "02-after-click.png", actions: ["click"], expect: ["tap"] },
  { file: "03-after-down.png", actions: ["down"], expect: ["scroll_down"] },
  {
    file: "04-after-hold.png",
    actions: ["long_press", "long_press_release"],
    expect: ["hold_start", "hold_end"],
  },
];

let failures = 0;

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} detail
 */
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} (${detail})`);
}

/** @param {string} type */
const upgradeLine = (type) =>
  new RegExp(`^\\[backchannel\\] bridge upgrade id=2 content="Last input: ${type} \\(#\\d+\\)"$`);

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

const sim = await startSim(portsFromArgs()).catch((error) => {
  console.log(`FAIL boot (${error.message})`);
  process.exit(1);
});

try {
  /** @type {Buffer} */
  let previous = await sim.screenshot("01-ready.png");
  const lit = litPixelCount(previous);
  check("ready screenshot has lit pixels", lit > 0, `${lit} lit pixels in 01-ready.png`);

  for (const step of STEPS) {
    const lastId = (await sim.consoleEntries()).at(-1)?.id ?? -1;
    let latest = previous;
    for (const action of step.actions) {
      await sim.input(action);
      latest = await waitForLensChange(sim, latest);
    }
    writeFileSync(path.join(SIM_DIR, step.file), latest);
    check(
      `${step.file} differs from the screenshot before it`,
      !samePixels(previous, latest),
      `after ${step.actions.join(" + ")}`,
    );
    previous = latest;

    const entries = (await sim.consolePage(lastId)).entries;
    for (const type of step.expect) {
      const line = entries.find((entry) => upgradeLine(type).test(entry.message));
      check(
        `console shows "Last input: ${type}" sent by textContainerUpgrade`,
        line !== undefined,
        line?.message ?? `no matching line among ${entries.length} entries`,
      );
    }
    const ops = bridgeOps(entries);
    check(
      `${step.actions.join(" + ")} reached the lens only through text upgrades`,
      ops.length === step.expect.length && ops.every((op) => op === "upgrade"),
      `bridge ops: ${ops.join(", ") || "none"}`,
    );
  }

  await sim.webviewScreenshot("05-webview.png");
  const all = await sim.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );
  const ops = bridgeOps(all);
  check(
    "bridge saw one create and no rebuild",
    ops.filter((op) => op === "create").length === 1 && !ops.includes("rebuild"),
    `bridge ops: ${ops.join(", ")}`,
  );
} catch (error) {
  check("smoke run completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await sim.stop();
}

// The simulator logs every bridge call it receives, which proves the path from the host side.
const hostLog = readFileSync(path.join(SIM_DIR, "simulator.log"), "utf8");
const hostCalls =
  hostLog.match(
    /\b(CreateStartUpPageContainer|RebuildPageContainer|TextContainerUpgrade)\b.*$/gm,
  ) ?? [];
const tapUpgrade = hostCalls.find((call) =>
  /^TextContainerUpgrade .*Last input: tap \(#\d+\)/.test(call),
);
check(
  "simulator received the tap as TextContainerUpgrade and no RebuildPageContainer",
  tapUpgrade !== undefined && !hostCalls.some((call) => call.startsWith("RebuildPageContainer")),
  tapUpgrade ?? `host calls: ${hostCalls.map((call) => call.split(" ")[0]).join(", ") || "none"}`,
);

console.log(failures === 0 ? "smoke: all checks passed" : `smoke: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
