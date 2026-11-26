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

  const scanned = await untilBrief(socket, "@elena_tonx", "scanned handle brief");
  const scannedBrief = briefIn(scanned);
  check(
    '"@elena_tonx" yields a brief for Elena Volkova at TonX',
    scanned.some((message) => message.type === "research_progress") &&
      scannedBrief?.person.name === "Elena Volkova" &&
      scannedBrief.person.company === "TonX" &&
      scannedBrief.goal === "",
    JSON.stringify(scanned.at(-1)),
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
  const relay = await startRelay(false);
  try {
    for (const [method, path] of [
      ["POST", "/dev/pairing-code"],
      ["GET", "/dev/telegram/outbox"],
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
