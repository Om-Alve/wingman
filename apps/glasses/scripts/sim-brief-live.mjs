import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LENS_BODY_LINES as BODY_LINES,
  LENS_LINE_CHARS as LINE_CHARS,
} from "../../../packages/shared/src/lens.ts";
import {
  adapterModes,
  autoPairPath,
  resetRelayLog,
  sparePort,
  startRelay,
} from "./relay-process.mjs";
import {
  createChecks,
  gesture,
  groupAlive,
  lensLines,
  SIM_DIR,
  shoot,
  simArgs,
  sleep,
  startSim,
  waitForLens,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").Sim} Sim */
/** @typedef {import("./sim.mjs").Lens} Lens */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */

const DEFAULT_SAY = "Satya Nadella from Microsoft, I want to pitch a developer tool for agents";
const RELAY_PORTS = { first: 8850, last: 8899 };
const RELAY_LOG = "brieflive-relay";
const SEND_UTTERANCE = "[wingman] send utterance";
const UTTERANCE_MS = 20_000;
const BRIEF_MS = 45_000;
// The relay gives prepared answers up 20 s after it asks for them.
const ANSWERS_MS = 25_000;
const MIN_DONE_STEPS = 4;
// A step that ran shows its detail; these two are what a failed or slow one shows instead.
const NOT_DONE = new Set(["...", "Timed out", "Unavailable"]);
const FOUND = /^(Recent posts|Web|X): [1-9]\d* /;
/** @type {Record<string, string>} */
const NEEDS = {
  llm: "ANTHROPIC_API_KEY",
  research: "EXA_API_KEY",
  profile: "NOTION_TOKEN and NOTION_PROFILE_PAGE_ID",
};

const { check, failures } = createChecks();

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[wingman\] bridge (\w+)/)?.[1] ?? []);

/** @param {Lens} lens */
const pageOf = (lens) => lens.title.match(/ (\d)\/\d$/)?.[1] ?? "none";

/** @param {Lens} lens */
const pageCountOf = (lens) => Number(lens.title.match(/ \d\/(\d)$/)?.[1] ?? 0);

/** @param {string} line */
const stepOf = (line) => {
  const colon = line.indexOf(": ");
  return { label: line.slice(0, colon), detail: line.slice(colon + 2) };
};

/**
 * The first console entry whose message is exactly `message`.
 * @param {Sim} sim
 * @param {string} message
 * @param {number} timeoutMs
 * @returns {Promise<ConsoleEntry>}
 */
async function waitForEntry(sim, message, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const entry = (await sim.consoleEntries()).find((seen) => seen.message === message);
    if (entry !== undefined) return entry;
    if (Date.now() > deadline) throw new Error(`no "${message}" line within ${timeoutMs} ms`);
    await sleep(100);
  }
}

/** @param {Lens} lens */
const printPage = (lens) => [lens.title, ...lens.body.map((line) => `  ${line}`)].join("\n");

const args = simArgs();
const say = args.say ?? DEFAULT_SAY;
// The person is what comes before " from " or the first comma, as in the default.
const person = (say.split(/,| from /i)[0] ?? "").trim();
const relayPort = args.relayPort || (await sparePort(RELAY_PORTS));
const dataDir = mkdtempSync(path.join(tmpdir(), "wingman-sim-brief-live-"));
const databasePath = path.join(dataDir, "relay.db");
resetRelayLog(RELAY_LOG);

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;
/** @type {Lens[]} */
const pages = [];
let exitCode = 0;

try {
  relay = await startRelay({ port: relayPort, databasePath, logName: RELAY_LOG, adapters: "env" });
  for (const line of relay.startup) console.log(line);
  const modes = adapterModes(relay.startup);
  const missing = Object.keys(NEEDS).filter((port) => modes[port] !== "live");
  if (missing.length > 0) {
    console.error(
      `sim:brief-live needs live ${missing.join(", ")}. Set ${missing
        .map((port) => NEEDS[port])
        .join("; ")} in the root .env.`,
    );
    exitCode = 2;
  } else {
    const pagePath = await autoPairPath(relay.base, { say });
    console.log(`relay ${relay.base}, person ${person}, saying "${say}"`);
    sim = await startSim({
      vitePort: args.vitePort,
      automationPort: args.automationPort,
      path: pagePath,
      label: "-brieflive",
    });
    const live = sim;

    // 01
    const sentAt = await waitForEntry(live, SEND_UTTERANCE, UTTERANCE_MS);
    await waitForLens(live, sentAt.id, (line) => line.kind === "researching", BRIEF_MS);
    await shoot(live, "brieflive-01-researching.png", 1000);
    // The elapsed check below holds the brief to BRIEF_MS; this wait only bounds the walk.
    let lens = await waitForLens(live, sentAt.id, (line) => line.kind === "brief", BRIEF_MS * 2);
    const researching = lensLines((await live.consolePage(sentAt.id)).entries).filter(
      (line) => line.id < lens.id && line.kind === "researching",
    );
    const lastResearch = researching.at(-1);
    const done = new Set(
      researching.flatMap((line) =>
        line.body.map(stepOf).flatMap(({ label, detail }) => (NOT_DONE.has(detail) ? [] : label)),
      ),
    );
    check(
      `01 the researching screen appears and at least ${MIN_DONE_STEPS} steps reach a done detail`,
      researching.length > 0 && done.size >= MIN_DONE_STEPS,
      `${researching.length} researching screens; done: ${[...done].join(", ") || "none"}; last: ${lastResearch ? lastResearch.body.join(" / ") : "none"}`,
    );

    // 02
    const elapsedMs = lens.ts - sentAt.ts;
    await shoot(live, "brieflive-02-brief.png");
    check(
      `02 a brief opens within ${BRIEF_MS} ms, titled ${person}`,
      elapsedMs <= BRIEF_MS &&
        lens.title.toLowerCase().startsWith(person.toLowerCase()) &&
        pageOf(lens) === "1",
      `${elapsedMs} ms from send utterance to the first brief screen; ${lens.title}`,
    );
    console.log(`elapsed ${elapsedMs} ms`);
    // The relay sends the brief again, same page, once its prepared answers are written.
    const answered = await waitForLens(
      live,
      lens.id,
      (line) =>
        line.kind === "brief" && pageOf(line) === "1" && pageCountOf(line) > pageCountOf(lens),
      ANSWERS_MS,
    ).catch(() => null);
    console.log(
      answered === null
        ? `no prepared answers within ${ANSWERS_MS} ms of the brief`
        : `prepared answers ${answered.ts - sentAt.ts} ms after send utterance`,
    );
    if (answered !== null) lens = answered;
    pages.push(lens);

    // 03
    await shoot(live, "brieflive-03-page1.png");
    const found = (lastResearch?.body ?? []).filter((line) => FOUND.test(line));
    const headline = lens.body[0] ?? "";
    check(
      "03 page 1 opens on a headline, and no line of it is cut",
      headline !== "" &&
        !headline.startsWith("- ") &&
        !headline.startsWith("Goal: ") &&
        !lens.body.some((line) => line.endsWith("...")),
      `headline "${headline}"; ${lens.body.join(" / ")}`,
    );

    // 04
    lens = await gesture(live, lens.id, ["down"]);
    const recent = lens.body[0] === "Recent";
    if (recent) {
      await shoot(live, "brieflive-04-recent.png");
      pages.push(lens);
      lens = await gesture(live, lens.id, ["down"]);
    }
    const recentBody = recent ? (pages.at(-1)?.body ?? []) : [];
    check(
      "04 when posts or pages were found, page 2 is Recent with a hook, each line whole and without its source",
      found.length === 0 ||
        (recentBody[1]?.startsWith("- ") === true &&
          !recentBody.some((line) => line.endsWith("...") || line.endsWith(")"))),
      `found ${found.join(", ") || "nothing"}; ${recentBody.join(" / ") || "no Recent page"}`,
    );
    const anglePage = recent ? 3 : 2;
    await shoot(live, `brieflive-04-page${anglePage}.png`);
    pages.push(lens);
    const angle = lens.body.slice(1);
    check(
      `04 page ${anglePage} starts Your angle and has at least one line`,
      pageOf(lens) === `${anglePage}` &&
        lens.body[0] === "Your angle" &&
        angle.some((line) => line !== ""),
      angle.join(" / "),
    );

    // 05
    lens = await gesture(live, lens.id, ["down"]);
    const sayPage = anglePage + 1;
    await shoot(live, `brieflive-05-page${sayPage}.png`);
    pages.push(lens);
    const openerEnd = lens.body.findIndex((line, index) => index > 0 && ["", "Ask"].includes(line));
    const opener = lens.body
      .slice(1, openerEnd < 0 ? undefined : openerEnd)
      .join(" ")
      .trim();
    check(
      `05 page ${sayPage} has Open with and a non-empty opener`,
      pageOf(lens) === `${sayPage}` && lens.body[0] === "Open with" && opener !== "",
      opener,
    );

    // 06
    const pageCount = pageCountOf(lens);
    for (let page = sayPage + 1; page < pageCount; page++) {
      lens = await gesture(live, lens.id, ["down"]);
      await shoot(live, `brieflive-06-page${page}.png`);
      pages.push(lens);
      check(
        `06 page ${page} is If asked with each question and answer whole`,
        lens.title.startsWith("If asked - ") &&
          lens.body[0]?.startsWith("Q: ") === true &&
          !lens.body.some((line) => line.endsWith("...")),
        lens.body.join(" / "),
      );
    }
    lens = await gesture(live, lens.id, ["down"]);
    await shoot(live, `brieflive-06-page${pageCount}.png`);
    pages.push(lens);
    const research = lens.body.at(-1) ?? "";
    check(
      `06 the last page, ${pageCount}, ends with a Research: line`,
      pageCount >= 4 && pageOf(lens) === `${pageCount}` && research.startsWith("Research: "),
      research,
    );

    // 07
    const tooLong = pages.flatMap((page) =>
      [page.title, ...page.body, page.hint].filter((line) => line.length > LINE_CHARS),
    );
    const tooTall = pages.filter((page) => page.body.length > BODY_LINES);
    check(
      `07 no line is longer than ${LINE_CHARS} characters and no page has more than ${BODY_LINES} lines`,
      pages.length === pageCount && tooLong.length === 0 && tooTall.length === 0,
      `${pages.map((page) => page.body.length).join(", ")} body lines; longest ${Math.max(...pages.flatMap((page) => [page.title, ...page.body, page.hint].map((line) => line.length)))} characters${tooLong.length > 0 ? `; too long: ${tooLong.join(" | ")}` : ""}`,
    );

    // 08
    const all = await live.consoleEntries();
    writeFileSync(
      path.join(SIM_DIR, "brieflive-console.json"),
      `${JSON.stringify(all, null, 2)}\n`,
    );
    const ops = bridgeOps(all);
    const count = (/** @type {string} */ op) => ops.filter((seen) => seen === op).length;
    const errors = all.filter(
      (entry) => entry.level === "error" || /uncaught/i.test(entry.message),
    );
    check(
      "08 one page create, zero rebuilds, and no console errors",
      count("create") === 1 && count("rebuild") === 0 && errors.length === 0,
      `${count("create")} create, ${count("upgrade")} upgrade, ${count("rebuild")} rebuild; ${errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`}`,
    );
    const hostLog = readFileSync(path.join(SIM_DIR, "simulator-brieflive.log"), "utf8");
    const rebuilds = hostLog.match(/\bRebuildPageContainer\b/g)?.length ?? 0;
    check("08 the simulator log shows no RebuildPageContainer", rebuilds === 0, `${rebuilds}`);
  }
} catch (error) {
  check("brief-live walk completed", false, error instanceof Error ? error.message : String(error));
  const entries = await sim?.consoleEntries().catch(() => null);
  if (entries) {
    writeFileSync(
      path.join(SIM_DIR, "brieflive-console.json"),
      `${JSON.stringify(entries, null, 2)}\n`,
    );
  }
} finally {
  const pids = [...(sim?.pids ?? []), ...(relay === null ? [] : [relay.pid])];
  await sim?.stop();
  await relay?.stop();
  rmSync(dataDir, { recursive: true, force: true });
  if (exitCode === 0) {
    const alive = pids.filter((pid) => groupAlive(pid));
    check(
      "08 every process the walk started is stopped",
      pids.length > 0 && alive.length === 0,
      `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
    );
  }
}

if (pages.length > 0) {
  console.log("\nThe brief as the lens showed it:\n");
  console.log(pages.map(printPage).join("\n\n"));
}
if (exitCode === 0) {
  console.log(
    failures() === 0
      ? "brief-live walk: all checks passed"
      : `brief-live walk: ${failures()} failed`,
  );
}
process.exit(exitCode === 2 ? 2 : failures() === 0 ? 0 : 1);
