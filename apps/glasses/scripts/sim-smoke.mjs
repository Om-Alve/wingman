import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { litPixelCount, portsFromArgs, SIM_DIR, startSim, waitForStableLens } from "./sim.mjs";

/** @typedef {import("./sim.mjs").SimAction} SimAction */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */
/** @typedef {{ id: number; kind: string; title: string; body: string[]; hint: string }} Lens */

const SCREEN_LINE = /^\[backchannel\] screen (\w+) (\{.*\})$/;
const WAIT_MS = 8000;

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

/**
 * Every dispatch logs the screen kind and the three lens boxes after the lens shows them.
 * @param {ConsoleEntry[]} entries
 * @returns {Lens[]}
 */
function lensLines(entries) {
  return entries.flatMap((entry) => {
    const match = entry.message.match(SCREEN_LINE);
    if (!match) return [];
    const boxes = JSON.parse(match[2] ?? "{}");
    return [
      {
        id: entry.id,
        kind: match[1] ?? "",
        title: boxes.title ?? "",
        body: String(boxes.body ?? "").split("\n"),
        hint: boxes.hint ?? "",
      },
    ];
  });
}

/** @param {Lens} lens */
const describe = (lens) => `${lens.kind}: ${lens.title} | ${lens.body.join(" / ")} | ${lens.hint}`;

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sim = await startSim(portsFromArgs()).catch((error) => {
  console.log(`FAIL boot (${error.message})`);
  process.exit(1);
});

let lastId = -1;

/**
 * Waits for a screen line after `sinceId` that satisfies `done`.
 * @param {number} sinceId
 * @param {(lens: Lens) => boolean} done
 * @returns {Promise<{ lens: Lens; seen: Lens[] }>}
 */
async function waitForLens(sinceId, done) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const page = await sim.consolePage(sinceId < 0 ? undefined : sinceId);
    const seen = lensLines(page.entries);
    const lens = seen.find(done);
    if (lens) return { lens, seen: seen.filter((line) => line.id <= lens.id) };
    if (Date.now() > deadline) {
      throw new Error(
        `no matching screen after console id ${sinceId}; saw ${seen.map(describe).join(" || ") || "nothing"}`,
      );
    }
    await sleep(100);
  }
}

/**
 * Sends each action, waits for the screen line each one produces, then waits for `done`,
 * and saves the settled lens.
 * @param {string} file
 * @param {SimAction[]} actions
 * @param {(lens: Lens) => boolean} done
 */
async function step(file, actions, done) {
  const startId = lastId;
  for (const action of actions) {
    await sim.input(action);
    const { lens } = await waitForLens(lastId, () => true);
    lastId = lens.id;
  }
  const { lens } = await waitForLens(startId, (line) => line.id >= lastId && done(line));
  lastId = lens.id;
  const png = await waitForStableLens(sim);
  writeFileSync(path.join(SIM_DIR, file), png);
  const seen = lensLines((await sim.consolePage(startId)).entries).filter(
    (line) => line.id <= lens.id,
  );
  return { lens, seen, png };
}

/** @param {Lens} lens */
const selected = (lens) => lens.body.find((line) => line.startsWith("> ")) ?? "none";

try {
  {
    const { lens } = await waitForLens(-1, (line) => line.body.includes("> Open Alex dossier"));
    lastId = lens.id;
    writeFileSync(path.join(SIM_DIR, "01-radar.png"), await waitForStableLens(sim));
    check("01 radar title", lens.title === "BACKCHANNEL - RADAR", describe(lens));
    check(
      "01 radar menu has all three items, cursor on the first",
      ["> Open Alex dossier", "  Speak", "  Pending intros (2)"].every((item) =>
        lens.body.includes(item),
      ),
      lens.body.join(" / "),
    );
  }

  {
    const { lens } = await step("02-radar-intros-item.png", ["down", "down"], () => true);
    check(
      "02 down twice puts the cursor on Pending intros",
      selected(lens) === "> Pending intros (2)",
      selected(lens),
    );
  }

  {
    const { lens } = await step("03-intros.png", ["click"], () => true);
    check(
      "03 click opens the intro list with both intros",
      lens.kind === "intros" &&
        lens.title === "PENDING INTROS (2)" &&
        lens.body.some((line) => line.endsWith("Elena <-> Alex: G2 distribution")) &&
        lens.body.some((line) => line.endsWith("Maya <-> Elena: Demo Day slot")),
      describe(lens),
    );
  }

  {
    const { lens, png } = await step("04-radar-back.png", ["double_click"], () => true);
    check(
      "04 double_click returns to radar and the lens stays lit",
      lens.kind === "radar" && litPixelCount(png) > 0,
      `${describe(lens)}; ${litPixelCount(png)} lit pixels`,
    );
  }

  {
    const { lens } = await step("05-alex-dossier.png", ["up", "up", "click"], () => true);
    check(
      "05 up twice then click opens Alex's dossier",
      lens.kind === "dossier" &&
        lens.title.startsWith("ALEX CHEN - SEQUOIA") &&
        lens.body[0] === 'Last TG Oct 12: "send traction"' &&
        lens.hint.endsWith("1/2"),
      describe(lens),
    );
  }

  {
    const { lens } = await step("06a-alex-older.png", ["down"], () => true);
    check(
      "06 down shows page 2 with older touchpoints",
      lens.hint.endsWith("2/2") && lens.body[0] === 'Gmail Sep 28: "Re: Backchannel deck"',
      describe(lens),
    );
    const back = await step("06b-alex-summary.png", ["up"], () => true);
    check(
      "06 up returns to page 1",
      back.lens.hint.endsWith("1/2") && back.lens.body[0] === 'Last TG Oct 12: "send traction"',
      describe(back.lens),
    );
  }

  {
    const { lens } = await step("07a-listening.png", ["long_press"], () => true);
    check(
      "07 long_press starts recording",
      lens.kind === "listening" && lens.title === "LISTENING" && lens.body[0] === "Speak now",
      describe(lens),
    );
    const release = await step(
      "07b-elena-dossier.png",
      ["long_press_release"],
      (line) => line.kind === "dossier",
    );
    check(
      "07 long_press_release moves to thinking and shows the transcript",
      release.seen.some((line) => line.title === "THINKING") &&
        release.seen.some((line) => line.body[0] === "Elena from TonX"),
      release.seen.map((line) => line.title).join(" -> "),
    );
    check(
      "07 then Elena's dossier arrives from the fixture link",
      release.lens.title === "ELENA VOLKOVA - TONX (Head of Ecosystem) [TG CRM]",
      describe(release.lens),
    );
  }

  {
    const { lens } = await step("08a-listening-from-dossier.png", ["click"], () => true);
    check(
      "08 click on the dossier starts listening",
      lens.kind === "listening" && lens.title === "LISTENING",
      describe(lens),
    );
    const stopped = await step(
      "08b-elena-dossier.png",
      ["click"],
      (line) => line.kind === "dossier",
    );
    check(
      "08 click stops, thinks, and shows Elena's dossier again",
      stopped.seen.some((line) => line.title === "THINKING") &&
        stopped.lens.title.startsWith("ELENA VOLKOVA - TONX"),
      stopped.seen.map((line) => line.title).join(" -> "),
    );
  }

  await sim.webviewScreenshot("09-webview.png");
  const all = await sim.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "09 console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );
  const ops = bridgeOps(all);
  check(
    "09 bridge log shows exactly one create and zero rebuilds",
    ops.filter((op) => op === "create").length === 1 && !ops.includes("rebuild"),
    `${ops.filter((op) => op === "create").length} create, ${ops.filter((op) => op === "upgrade").length} upgrade, ${ops.filter((op) => op === "rebuild").length} rebuild`,
  );
} catch (error) {
  check("walk completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await sim.stop();
}

// The simulator logs every bridge call it receives, which proves the path from the host side.
const hostLog = readFileSync(path.join(SIM_DIR, "simulator.log"), "utf8");
const hostCalls =
  hostLog.match(
    /\b(CreateStartUpPageContainer|RebuildPageContainer|TextContainerUpgrade)\b.*$/gm,
  ) ?? [];
const count = (/** @type {string} */ name) =>
  hostCalls.filter((call) => call.startsWith(name)).length;
check(
  "09 simulator log shows no RebuildPageContainer",
  count("TextContainerUpgrade") > 0 && count("RebuildPageContainer") === 0,
  `${count("CreateStartUpPageContainer")} create, ${count("TextContainerUpgrade")} upgrade, ${count("RebuildPageContainer")} rebuild`,
);

console.log(failures === 0 ? "walk: all checks passed" : `walk: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
