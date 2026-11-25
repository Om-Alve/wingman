import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getJson, postJson, resetRelayLog, sparePort, startRelay } from "./relay-process.mjs";
import {
  createChecks,
  describeLens,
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
/** @typedef {{ kind: "opt_in" | "message"; toHandle: string; text: string; introId?: string }} OutboxEntry */
/** @typedef {{ rowId: string; introId: string; status: string }} CrmRow */

const RELAY_PORTS = { first: 8850, last: 8899 };
const RELAY_LOG = "flowb-relay";
const LOOKUP = "Elena from TonX";
const UTTERANCE = "Intro Elena to Alex about Even G2 distribution";
const DRAFT = "Want an intro to Elena (TonX) re: Even G2 distribution?";
const ELENA_TITLE = "ELENA VOLKOVA - TONX (Head of Ecosystem) [TG CRM]";
const RADAR_HINT = "Tap open  Hold speak  2xTap exit";
const PREVIEW_HINT = "Tap select  Hold 2s send  2xTap cancel";
const INTRO_LIVE = "Intro live: Elena <-> Alex";
const HOLD_MS = 1500;
// 100 ms of 16 kHz signed 16-bit mono PCM.
const FRAME_BYTES = 3200;
const COUNTDOWN_MS = 5000;
const ANSWER_MS = 10_000;
const AUDIO_LINE = /^\[backchannel\] audio sent (\d+) frames (\d+) bytes$/;

const { check, failures } = createChecks();
/** @type {Array<{ label: string; ms: number }>} */
const timings = [];

const EVENT_LINE = /^\[backchannel\] event (\{.*\})$/;
/** @type {Record<number, string>} */
const EVENT_INPUTS = {
  1: "up",
  2: "down",
  3: "double_click",
  9: "long_press",
  10: "long_press_release",
};

/**
 * Names a logged bridge event the way the automation port names the input that causes it.
 * A spurious event, such as a click on the simulator window, shows up as an extra name.
 * @param {{ textEvent?: { eventType?: number }; listEvent?: { eventType?: number }; sysEvent?: { eventType?: number } }} event
 */
function inputName(event) {
  const type = (event.textEvent ?? event.listEvent ?? event.sysEvent)?.eventType;
  return type === undefined ? "click" : (EVENT_INPUTS[type] ?? `event ${type}`);
}

/** @param {unknown} value */
const show = (value) => JSON.stringify(value);

/** @param {Lens[]} lines */
const trail = (lines) => lines.map((line) => `${line.title}: ${line.body[0] ?? ""}`).join(" -> ");

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

/**
 * The radar body has a "NEXT (8m)" line that counts down by itself, so two screen lines that
 * differ only there are the same notice.
 * @param {Lens} a
 * @param {Lens} b
 */
const sameApartFromClock = (a, b) =>
  a.kind === b.kind &&
  a.title === b.title &&
  a.hint === b.hint &&
  a.body.slice(1).join("\n") === b.body.slice(1).join("\n");

const args = simArgs();
const relayPort = args.relayPort || (await sparePort(RELAY_PORTS));
const ports = { vitePort: args.vitePort, automationPort: args.automationPort };
const dataDir = mkdtempSync(path.join(tmpdir(), "backchannel-sim-flow-b-"));
const databasePath = path.join(dataDir, "relay.db");
resetRelayLog(RELAY_LOG);

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;

try {
  relay = await startRelay({ port: relayPort, databasePath, logName: RELAY_LOG });
  const base = relay.base;
  const health = await getJson(`${base}/health`);
  const issued = await postJson(`${base}/dev/pairing-code`);
  if (issued.ok !== true) throw new Error(`no pairing code: ${show(issued)}`);
  const query = `/?relayUrl=${encodeURIComponent(base)}&code=${issued.code}`;
  console.log(`relay ${base} (adapters ${show(health.adapters)}), page ${query}`);
  sim = await startSim({ ...ports, path: query, label: "-flowb" });
  const live = sim;

  /** @returns {Promise<OutboxEntry[]>} */
  const outbox = async () => (await getJson(`${base}/dev/telegram/outbox`)).outbox;
  /** @returns {Promise<CrmRow[]>} */
  const crmRows = async () => (await getJson(`${base}/dev/crm/rows`)).rows;
  /**
   * @param {string} introId
   * @returns {Promise<{ ok: boolean; reply: string }>}
   */
  const answer = (introId) => postJson(`${base}/dev/telegram/answer`, { introId, accepted: true });

  /**
   * Console entries after `sinceId` whose message is exactly `line`.
   * @param {number} sinceId
   * @param {string} line
   */
  const logged = async (sinceId, line) =>
    (await live.consolePage(sinceId < 0 ? undefined : sinceId)).entries.filter(
      (entry) => entry.message === line,
    );

  /**
   * Holds for HOLD_MS like a wearer speaking, then waits for the screen the relay answers with.
   * @param {number} sinceId
   * @param {(lens: Lens) => boolean} done
   */
  const holdToSpeak = async (sinceId, done) => {
    const heldAt = Date.now();
    const listening = await gesture(live, sinceId, ["long_press"]);
    await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
    await live.input("long_press_release");
    const answered = await waitForLens(live, listening.id, done, ANSWER_MS);
    const seen = lensLines((await live.consolePage(sinceId)).entries).filter(
      (line) => line.id <= answered.id,
    );
    const [stop] = await logged(listening.id, "[backchannel] send audio_stop");
    const audio = (await live.consolePage(sinceId)).entries
      .map((entry) => entry.message.match(AUDIO_LINE))
      .find((match) => match !== null);
    return {
      lens: answered,
      seen,
      releasedAt: stop?.ts ?? Number.NaN,
      sent: { frames: Number(audio?.[1] ?? 0), bytes: Number(audio?.[2] ?? 0) },
    };
  };

  /** @param {Lens[]} seen */
  const listenedThenThought = (seen) => {
    const listening = seen.findIndex((line) => line.title === "LISTENING");
    const thinking = seen.findIndex((line) => line.title === "THINKING");
    return listening >= 0 && thinking > listening;
  };

  /**
   * @param {Lens[]} seen
   * @param {string} text
   */
  const showedTranscript = (seen, text) =>
    seen.some((line) => line.kind === "listening" && line.body.join(" ") === text);

  // 1
  let lens = await waitForLens(
    live,
    -1,
    (line) =>
      line.kind === "radar" &&
      line.hint === RADAR_HINT &&
      line.body.includes("2 pending intros - 0 connected today"),
  );
  await shoot(live, "flowb-01-radar.png");
  const linkLines = await logged(-1, "[backchannel] link online");
  check(
    "01 the relay radar is on the lens and the link is online",
    lens.title === "BACKCHANNEL - RADAR" &&
      lens.body[0]?.includes("ALEX CHEN") === true &&
      linkLines.length === 1 &&
      health.adapters?.telegram === "fake" &&
      health.adapters?.stt === "fake",
    `${describeLens(lens)}; ${linkLines.length} link online lines; adapters ${show(health.adapters)}`,
  );

  // 2
  const scripted = await postJson(`${base}/dev/stt/script`, { transcripts: [LOOKUP, UTTERANCE] });
  check("02 the speech fake takes both transcripts", scripted.ok === true, show(scripted));

  // 3
  const lookup = await holdToSpeak(lens.id, (line) => line.kind === "dossier");
  lens = lookup.lens;
  await shoot(live, "flowb-03-elena.png");
  timings.push({
    label: "step 3: hold release (send audio_stop) to dossier on lens",
    ms: lens.ts - lookup.releasedAt,
  });
  check(
    "03 a hold goes LISTENING then THINKING and shows the transcript",
    listenedThenThought(lookup.seen) && showedTranscript(lookup.seen, LOOKUP),
    trail(lookup.seen),
  );
  check(
    "03 the lens lands on Elena's dossier from the relay",
    lens.title === ELENA_TITLE &&
      lens.body[0] === 'Last TG Nov 2: "Let\'s sync in Dubai on G2 apps"',
    describeLens(lens),
  );
  const heard = await getJson(`${base}/dev/stt/last`);
  check(
    `03 the relay heard at least 5 frames of ${FRAME_BYTES} bytes, every frame the glasses sent`,
    heard.ok === true &&
      heard.frames >= 5 &&
      heard.bytes === heard.frames * FRAME_BYTES &&
      heard.frames === lookup.sent.frames &&
      heard.bytes === lookup.sent.bytes,
    `relay ${heard.frames} frames ${heard.bytes} bytes; glasses sent ${lookup.sent.frames} frames ${lookup.sent.bytes} bytes`,
  );

  // 4
  const intro = await holdToSpeak(lens.id, (line) => line.kind === "preview");
  lens = intro.lens;
  await shoot(live, "flowb-04-preview.png");
  timings.push({
    label: "step 4: hold release (send audio_stop) to preview on lens",
    ms: lens.ts - intro.releasedAt,
  });
  check(
    "04 a hold on the dossier goes LISTENING then THINKING and shows the utterance",
    listenedThenThought(intro.seen) && showedTranscript(intro.seen, UTTERANCE),
    trail(intro.seen),
  );
  check(
    "04 the preview offers Send, the TG opt-in, the Notion line, and the drafted question",
    lens.title === "INTRO PREVIEW" &&
      lens.body[0] === "> Send (5s undo)" &&
      lens.body[1] === "  [x] TG opt-in -> @alexchen" &&
      lens.body[2] === "  [x] Notion: Elena <-> Alex (Pending)" &&
      lens.body.slice(3).join(" ") === `"${DRAFT}"` &&
      lens.hint === PREVIEW_HINT,
    describeLens(lens),
  );
  check(
    "04 the second hold also reached the relay as audio",
    intro.sent.frames >= 5 && intro.sent.bytes === intro.sent.frames * FRAME_BYTES,
    `glasses sent ${intro.sent.frames} frames ${intro.sent.bytes} bytes`,
  );

  // 5
  lens = await gesture(live, lens.id, ["click"]);
  const firstDeadline = lens.ts + COUNTDOWN_MS;
  check(
    "05 click on Send starts the countdown",
    lens.kind === "countdown" && lens.title === "SENDING IN 5s",
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["click"]);
  await shoot(live, "flowb-05-cancelled.png");
  check(
    "05 click during the countdown cancels it",
    lens.kind === "preview" && lens.hint === "Cancelled" && lens.body[0] === "> Send (5s undo)",
    describeLens(lens),
  );
  await sleep(Math.max(0, firstDeadline + 1000 - Date.now()));
  const afterCancel = await outbox();
  const cancelledExecutes = await logged(-1, "[backchannel] send execute");
  check(
    "05 the outbox is still empty after the old deadline",
    afterCancel.length === 0 && cancelledExecutes.length === 0,
    `${afterCancel.length} outbox entries; ${cancelledExecutes.length} execute sends`,
  );

  // 6
  const beforeSend = lens.id;
  lens = await gesture(live, beforeSend, ["click"]);
  const sentLens = await waitForLens(
    live,
    lens.id,
    (line) => line.hint === "Sent 2/2",
    COUNTDOWN_MS + 3000,
  );
  // The intro update and the snapshot follow the executed reply; let them land.
  await sleep(1000);
  await shoot(live, "flowb-06-sent.png");
  const sendTrail = lensLines((await live.consolePage(beforeSend)).entries);
  const [execute, ...extraExecutes] = await logged(-1, "[backchannel] send execute");
  timings.push({
    label: "step 6: countdown end (send execute) to Sent 2/2 on lens",
    ms: sentLens.ts - (execute?.ts ?? Number.NaN),
  });
  const countdownTitles = [
    ...new Set(sendTrail.filter((line) => line.kind === "countdown").map((line) => line.title)),
  ];
  const sendingAt = sendTrail.findIndex((line) => line.hint === "Sending...");
  const sentAt = sendTrail.findIndex((line) => line.hint === "Sent 2/2");
  check(
    "06 the countdown runs down to Sending... and then Sent 2/2",
    countdownTitles.join(",") ===
      "SENDING IN 5s,SENDING IN 4s,SENDING IN 3s,SENDING IN 2s,SENDING IN 1s" &&
      sendingAt >= 0 &&
      sentAt > sendingAt,
    `${countdownTitles.join(" -> ")} -> ${sendTrail
      .slice(Math.max(0, sendingAt))
      .map((line) => line.hint)
      .join(" -> ")}`,
  );
  check(
    "06 exactly one execute was sent",
    execute !== undefined && extraExecutes.length === 0,
    `${execute === undefined ? 0 : 1 + extraExecutes.length} execute sends`,
  );
  const lastAfterSend = sendTrail.at(-1);
  check(
    "06 the lens still says Sent 2/2 after the intro update and snapshot",
    lastAfterSend?.hint === "Sent 2/2" && lastAfterSend.title === ELENA_TITLE,
    `${sendTrail.length - sentAt - 1} screen lines after Sent 2/2; last ${lastAfterSend ? describeLens(lastAfterSend) : "nothing"}`,
  );
  const sentOutbox = await outbox();
  const [optIn] = sentOutbox;
  const introId = optIn?.introId ?? "";
  check(
    "06 the outbox has one opt-in to alexchen with the drafted text",
    sentOutbox.length === 1 &&
      optIn?.kind === "opt_in" &&
      optIn.toHandle === "alexchen" &&
      optIn.text === DRAFT &&
      introId !== "",
    show(sentOutbox),
  );
  const sentRows = await crmRows();
  check(
    "06 the CRM has one PENDING_OPT_IN row for that intro",
    sentRows.length === 1 &&
      sentRows[0]?.status === "PENDING_OPT_IN" &&
      sentRows[0].introId === introId,
    show(sentRows),
  );

  // 7
  lens = await gesture(live, lastAfterSend?.id ?? sentLens.id, ["double_click"]);
  await shoot(live, "flowb-07-radar.png");
  check(
    "07 double_click returns to the radar with 3 pending intros",
    lens.body.includes("3 pending intros - 0 connected today") && lens.hint === RADAR_HINT,
    describeLens(lens),
  );

  // 8
  const answeredAt = Date.now();
  const accepted = await answer(introId);
  const liveLens = await waitForLens(live, lens.id, (line) => line.hint === INTRO_LIVE, 5000);
  timings.push({
    label: "step 8: answer POST to Intro live on lens",
    ms: liveLens.ts - answeredAt,
  });
  lens = await waitForLens(
    live,
    lens.id,
    (line) =>
      line.hint === INTRO_LIVE && line.body.includes("2 pending intros - 1 connected today"),
    5000,
  );
  await sleep(500);
  await shoot(live, "flowb-08-intro-live.png");
  check(
    "08 the accept puts Intro live on the radar with no input",
    accepted.ok === true && lens.kind === "radar" && lens.title === "BACKCHANNEL - RADAR",
    `${show(accepted)}; ${describeLens(lens)}`,
  );
  const acceptOutbox = await outbox();
  const connectMessages = acceptOutbox.slice(sentOutbox.length);
  check(
    "08 the outbox gained the two connect messages",
    connectMessages.length === 2 &&
      connectMessages.every((entry) => entry.kind === "message") &&
      connectMessages.map((entry) => entry.toHandle).join(",") === "alexchen,elena_tonx",
    show(connectMessages),
  );
  const acceptRows = await crmRows();
  check(
    "08 the CRM row is CONNECTED",
    acceptRows.length === 1 && acceptRows[0]?.status === "CONNECTED",
    show(acceptRows),
  );

  // 9
  const beforeRepeat = (await live.consoleEntries()).at(-1)?.id ?? lens.id;
  const repeated = await answer(introId);
  await sleep(2000);
  const repeatOutbox = await outbox();
  const repeatLines = lensLines((await live.consolePage(beforeRepeat)).entries).filter(
    (line) => !sameApartFromClock(line, lens),
  );
  check(
    "09 the same answer again sends nothing and adds no notice line",
    repeated.ok === true && repeatOutbox.length === acceptOutbox.length && repeatLines.length === 0,
    `${show(repeated)}; outbox ${acceptOutbox.length} -> ${repeatOutbox.length}; ${repeatLines.map(describeLens).join(" || ") || "no new screen line"}`,
  );

  // 10
  const all = await live.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "flowb-console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const ops = bridgeOps(all);
  const count = (/** @type {string} */ op) => ops.filter((seen) => seen === op).length;
  check(
    "10 the bridge saw one page create and zero rebuilds",
    count("create") === 1 && count("rebuild") === 0,
    `${count("create")} create, ${count("upgrade")} upgrade, ${count("rebuild")} rebuild`,
  );
  const received = all.flatMap((entry) => {
    const event = entry.message.match(EVENT_LINE)?.[1];
    return event === undefined ? [] : [inputName(JSON.parse(event))];
  });
  const sent = live.inputsSent();
  check(
    "10 the plugin received exactly the inputs the walk sent, in order",
    received.join(",") === sent.join(","),
    `sent ${sent.join(",")}; received ${received.join(",")}`,
  );
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "10 the console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );

  const pids = [...live.pids, relay.pid];
  await live.stop();
  sim = null;
  await relay.stop();
  relay = null;
  const alive = pids.filter((pid) => groupAlive(pid));
  check(
    "10 every process group the walk started is stopped",
    alive.length === 0,
    `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
  );
  const hostLog = readFileSync(path.join(SIM_DIR, "simulator-flowb.log"), "utf8");
  const rebuilds = hostLog.match(/\bRebuildPageContainer\b/g)?.length ?? 0;
  check(
    "10 the simulator log shows no RebuildPageContainer",
    rebuilds === 0,
    `${rebuilds} rebuilds`,
  );
} catch (error) {
  check("flow B walk completed", false, error instanceof Error ? error.message : String(error));
  const entries = await sim?.consoleEntries().catch(() => null);
  if (entries) {
    writeFileSync(
      path.join(SIM_DIR, "flowb-console.json"),
      `${JSON.stringify(entries, null, 2)}\n`,
    );
  }
} finally {
  await sim?.stop();
  await relay?.stop();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log("");
console.log("Timings (simulator and fake adapters, not hardware or live services):");
for (const { label, ms } of timings) {
  console.log(`  ${label.padEnd(60)} ${Number.isFinite(ms) ? `${ms} ms` : "not measured"}`);
}
console.log(
  failures() === 0 ? "flow B walk: all checks passed" : `flow B walk: ${failures()} failed`,
);
process.exit(failures() === 0 ? 0 : 1);
