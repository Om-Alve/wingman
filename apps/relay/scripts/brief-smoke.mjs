import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import { parseServerMessage } from "@backchannel/shared";
import { check, helloSocket, pairDemo, postJson, request, runSmoke, startRelay } from "./lib.mjs";

const RESEARCH_TIMEOUT_MS = 700;
const TIM = "Tim Cook from Apple, I want an internship";
const ELENA = "Elena Volkova from TonX, I want a Demo Day slot";
const ZED = "Zed Nobody from Nowhere, I want to say hello";
const SOURCES = ["profile", "playbook", "people", "posts", "web", "x"];
const FAST_MS = 3_000;
const SETTLE_MS = 800;

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reads every message, with the time it arrived, until the brief or an error.
async function collectBrief(socket, text, label) {
  const sentAt = performance.now();
  socket.send({ type: "utterance", text });
  const messages = [];
  for (;;) {
    const message = await socket.next(label);
    messages.push({ message, ms: Math.round(performance.now() - sentAt) });
    if (message.type === "brief" || message.type === "error") return messages;
  }
}

// A lookup is answered at once, so everything that arrives before its dossier was already sent.
async function drain(socket) {
  await sleep(SETTLE_MS);
  const extra = [];
  socket.send({ type: "lookup", query: "Elena" });
  for (;;) {
    const message = await socket.next("lookup after the brief");
    if (message.type === "dossier") return extra;
    extra.push(message);
  }
}

function progress(messages) {
  return messages.flatMap(({ message }) =>
    message.type === "research_progress" ? [`${message.step} ${message.status}`] : [],
  );
}

function stepMessages(messages, step) {
  return messages.filter(({ message }) => message.step === step);
}

function briefOf(messages) {
  const last = messages.at(-1)?.message;
  return last?.type === "brief" ? last.brief : null;
}

async function script(relay, body) {
  const scripted = await postJson(`${relay.base}/dev/research/script`, body);
  if (!scripted.json.ok) throw new Error(`research script failed: ${show(scripted.json)}`);
}

async function briefChecks() {
  const relay = await startRelay(true, { RESEARCH_TIMEOUT_MS: String(RESEARCH_TIMEOUT_MS) });
  let socket;
  try {
    const { deviceToken } = await pairDemo(relay);
    socket = (await helloSocket(relay, deviceToken)).socket;

    const tim = await collectBrief(socket, TIM, "Tim Cook brief");
    const timBrief = briefOf(tim);
    const steps = progress(tim);
    const doneSet = steps.slice(6, 12).sort().join(",");
    check(
      `"${TIM}" yields six started, six done, writing started and done, then a rich brief for Tim Cook at Apple that parses`,
      tim.every(({ message }) => parseServerMessage(JSON.stringify(message)).ok) &&
        steps.slice(0, 6).join(",") === SOURCES.map((step) => `${step} started`).join(",") &&
        doneSet ===
          SOURCES.map((step) => `${step} done`)
            .sort()
            .join(",") &&
        steps.slice(12).join(",") === "writing started,writing done" &&
        timBrief !== null &&
        timBrief.person.name === "Tim Cook" &&
        timBrief.person.company === "Apple" &&
        timBrief.goal === "an internship" &&
        timBrief.hooks.length >= 2 &&
        timBrief.hooks.every((hook) => hook.source.trim() !== "") &&
        timBrief.opener !== "" &&
        timBrief.ask !== "" &&
        timBrief.coverage === "rich" &&
        timBrief.sources.length > 0 &&
        timBrief.sources.every((source) => source.url.startsWith("https://")),
      show(tim),
    );

    const lastProgressMs = Math.max(
      ...tim.filter(({ message }) => message.type === "research_progress").map(({ ms }) => ms),
    );
    const briefMs = tim.at(-1)?.ms ?? Number.POSITIVE_INFINITY;
    check(
      `the brief arrives after its last progress message, ${briefMs} ms after the utterance (under ${FAST_MS} ms)`,
      tim.at(-1)?.message.type === "brief" && briefMs >= lastProgressMs && briefMs < FAST_MS,
      show(lastProgressMs, briefMs),
    );

    const reopened = await request(
      socket,
      { type: "open_brief", briefId: timBrief?.id ?? "missing" },
      "open_brief",
    );
    const unknown = await request(
      socket,
      { type: "open_brief", briefId: "brief-unknown" },
      "open_brief unknown",
    );
    check(
      "open_brief returns the same brief, and an unknown id returns not_found",
      reopened.type === "brief" &&
        isDeepStrictEqual(reopened.brief, timBrief) &&
        unknown.type === "error" &&
        unknown.code === "not_found",
      show(reopened, unknown),
    );

    await script(relay, { fail: ["posts", "x"] });
    const failing = await collectBrief(socket, TIM, "brief with failing sources");
    const failed = ["posts", "x"].map((step) =>
      stepMessages(failing, step).map(({ message }) => `${message.status}: ${message.detail}`),
    );
    check(
      "with posts and x failing, the brief still arrives, both steps report failed, and coverage is partial",
      JSON.stringify(failed) ===
        JSON.stringify([
          ["started: Reading their posts", "failed: Unavailable"],
          ["started: Checking X", "failed: Unavailable"],
        ]) && briefOf(failing)?.coverage === "partial",
      show(failed, briefOf(failing)),
    );

    await script(relay, { hang: ["people"] });
    const hanging = await collectBrief(socket, TIM, "brief with a hanging source");
    const timedOut = stepMessages(hanging, "people").find(
      ({ message }) => message.status === "failed",
    );
    check(
      `with people hanging, it reports failed Timed out after ${timedOut?.ms} ms (about ${RESEARCH_TIMEOUT_MS}) and the brief still arrives`,
      timedOut?.message.detail === "Timed out" &&
        timedOut.ms >= RESEARCH_TIMEOUT_MS - 50 &&
        timedOut.ms < RESEARCH_TIMEOUT_MS + 800 &&
        briefOf(hanging) !== null,
      show(hanging),
    );

    await script(relay, {});
    const zed = briefOf(await collectBrief(socket, ZED, "brief for an unknown person"));
    check(
      `"${ZED}" yields a thin brief with an opener and no hooks`,
      zed?.coverage === "thin" && zed.opener !== "" && zed.hooks.length === 0,
      show(zed),
    );

    await script(relay, { delayMs: 300 });
    socket.send({ type: "utterance", text: TIM });
    await sleep(100);
    const second = await collectBrief(socket, ELENA, "second brief");
    const extra = await drain(socket);
    const briefs = [...second.map(({ message }) => message), ...extra].filter(
      (message) => message.type === "brief",
    );
    check(
      "a second utterance during research yields exactly one brief, for the second person",
      briefs.length === 1 && briefs[0].brief.person.name === "Elena Volkova",
      show(briefs, extra),
    );

    await script(relay, {});
    const elena = await request(socket, { type: "utterance", text: "Elena from TonX" }, "lookup");
    check(
      '"Elena from TonX" still returns a dossier',
      elena.type === "dossier" && elena.dossier.name === "Elena Volkova",
      show(elena),
    );
  } finally {
    socket?.close();
    await relay.stop();
  }
}

await runSmoke(briefChecks);
