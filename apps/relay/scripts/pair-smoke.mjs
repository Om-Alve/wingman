import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  check,
  helloSocket,
  openSocket,
  pairDemo,
  postJson,
  request,
  runSmoke,
  startRelay,
  untilBarrier,
  untilBrief,
} from "./lib.mjs";

const MINUTE_MS = 60_000;
const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "smoke-pairing-secret-0123456789";

// The pair command as the owner runs it, with the secret it would read from .env.
function pairCommand(relay, secret) {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/pair.mjs", "--url", relay.base],
    { cwd: RELAY_DIR, env: { ...process.env, PAIRING_SECRET: secret }, encoding: "utf8" },
  );
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

async function devRelayChecks() {
  const relay = await startRelay(true, { DEMO_MEETING: "1" });
  let socket;
  try {
    const { code, deviceToken } = await pairDemo(relay);
    const helloAt = Date.now();
    const opened = await helloSocket(relay, deviceToken);
    socket = opened.socket;
    const { snapshot } = opened;
    const nextUp = snapshot.radar?.nextUp;
    const minutesOut = nextUp ? (Date.parse(nextUp.startsAtIso) - helloAt) / MINUTE_MS : Number.NaN;
    check(
      "snapshot has Alex Chen next up about 8 minutes out",
      snapshot.type === "snapshot" &&
        nextUp?.dossier.name === "Alex Chen" &&
        minutesOut > 7.5 &&
        minutesOut <= 8.5,
      JSON.stringify(snapshot),
    );
    check(
      "snapshot has no recent conversations",
      Array.isArray(snapshot.radar?.recent) && snapshot.radar.recent.length === 0,
      JSON.stringify(snapshot.radar),
    );

    const execute = await request(
      socket,
      { type: "execute", planId: "p_smoke", itemIds: [] },
      "execute",
    );
    check(
      "execute of an unknown plan returns not_found",
      execute.type === "error" && execute.code === "not_found",
      JSON.stringify(execute),
    );

    await intentChecks(socket, relay, deviceToken);

    const again = await postJson(`${relay.base}/pair`, { code });
    check(
      "redeeming the same code again returns already_used",
      again.status === 400 && again.json.error === "already_used",
      JSON.stringify(again),
    );

    const intruder = openSocket(relay.ws);
    await intruder.opened;
    const rejected = await request(
      intruder,
      { type: "hello", protocol: 1, deviceToken: "forged-token" },
      "unauthorized",
    );
    await intruder.closed("intruder close").catch(() => undefined);
    check(
      "a bad token gets unauthorized and is closed",
      rejected.type === "error" && rejected.code === "unauthorized" && intruder.isClosed(),
      `${JSON.stringify(rejected)} closed=${intruder.isClosed()}`,
    );
  } finally {
    socket?.close();
    await relay.stop();
  }
}

const ELENA_HISTORY = 'TG Nov 2: "Let\'s sync in Dubai on G2 apps"';

function briefIn(messages) {
  const last = messages.at(-1);
  return last?.type === "brief" ? last.brief : null;
}

async function intentChecks(socket, relay, deviceToken) {
  const elena = await untilBrief(socket, "Elena from TonX", "Elena brief");
  const elenaBrief = briefIn(elena);
  check(
    '"Elena from TonX" yields research progress, then a brief with an empty goal and a history line from the stored record',
    elena.some((message) => message.type === "research_progress") &&
      elenaBrief?.person.name === "Elena" &&
      elenaBrief.person.company === "TonX" &&
      elenaBrief.goal === "" &&
      elenaBrief.history[0] === ELENA_HISTORY,
    JSON.stringify(elena.at(-1)),
  );
  const answered = await socket.next("the brief again with its prepared answers");
  check(
    "the same brief follows with its prepared answers",
    answered.type === "brief" &&
      answered.brief.id === elenaBrief?.id &&
      (answered.brief.ifAsked ?? []).length > 0,
    JSON.stringify(answered),
  );

  const junk = await request(
    socket,
    { type: "utterance", text: "the quick brown fox jumps" },
    "junk",
  );
  check(
    'utterance "the quick brown fox jumps" returns bad_message',
    junk.type === "error" && junk.code === "bad_message",
    JSON.stringify(junk),
  );

  const followUp = await request(
    socket,
    { type: "utterance", text: "Great chat with Elena, send her our deck" },
    "follow-up plan",
  );
  check(
    'utterance "Great chat with Elena, send her our deck" returns a follow-up plan',
    followUp.type === "plan" &&
      followUp.plan.kind === "FOLLOW_UP" &&
      followUp.plan.title === "Follow up with Elena",
    JSON.stringify(followUp),
  );

  const zed = await request(
    socket,
    { type: "utterance", text: "Follow up with Zed, send the deck" },
    "zed",
  );
  check(
    'utterance "Follow up with Zed, send the deck" returns not_found naming Zed',
    zed.type === "error" && zed.code === "not_found" && zed.message.includes("Zed"),
    JSON.stringify(zed),
  );

  socket.send({ type: "discard", planId: followUp.plan?.id });
  const afterDiscard = await untilBarrier(socket, "after discard");
  check("discard replies nothing", afterDiscard.length === 0, JSON.stringify(afterDiscard));

  const { socket: second, snapshot } = await helloSocket(relay, deviceToken);
  try {
    check(
      "a second socket's snapshot still has Alex next up and no recent conversations",
      snapshot.type === "snapshot" &&
        snapshot.radar.nextUp?.dossier.name === "Alex Chen" &&
        snapshot.radar.recent.length === 0,
      JSON.stringify(snapshot.radar),
    );
  } finally {
    second.close();
  }
}

async function prodRelayChecks() {
  const relay = await startRelay(false, { PAIRING_SECRET: SECRET, WEARER_NAME: "Smoke Owner" });
  try {
    const refused = pairCommand(relay, "smoke-pairing-secret-wrong-0000");
    check(
      "the pair command with a wrong secret exits 1 and says the relay refused it",
      refused.status === 1 && refused.out.includes("refused PAIRING_SECRET"),
      refused.out,
    );
    const issued = pairCommand(relay, SECRET);
    const code = /^Pairing code: (\d{6})$/m.exec(issued.out)?.[1];
    check(
      "the pair command prints a 6-digit code, its expiry, and the relay URL",
      issued.status === 0 &&
        code !== undefined &&
        issued.out.includes(`Relay URL: ${relay.base}`) &&
        /^Expires: \S+, in 10 minutes$/m.test(issued.out),
      issued.out,
    );
    const paired = await postJson(`${relay.base}/pair`, { code });
    check(
      "that code pairs with POST /pair, as the plugin's pairing form sends it",
      paired.status === 200 &&
        paired.json.ok === true &&
        typeof paired.json.deviceToken === "string",
      JSON.stringify(paired),
    );

    for (const [method, path] of [
      ["POST", "/dev/pairing-code"],
      ["GET", "/dev/stt/last"],
    ]) {
      const res = await fetch(`${relay.base}${path}`, { method });
      check(
        `${method} ${path} is 404 with DEV_ROUTES=0`,
        res.status === 404,
        `status ${res.status}`,
      );
    }
  } finally {
    await relay.stop();
  }
}

await runSmoke(async () => {
  await devRelayChecks();
  await prodRelayChecks();
});
