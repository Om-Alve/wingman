import {
  check,
  helloSocket,
  openSocket,
  pairDemo,
  postJson,
  request,
  runSmoke,
  startRelay,
} from "./lib.mjs";

const MINUTE_MS = 60_000;

async function devRelayChecks() {
  const relay = await startRelay(true);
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
      "snapshot has 2 pending intros",
      snapshot.radar?.pendingIntros.length === 2,
      JSON.stringify(snapshot.radar?.pendingIntros),
    );

    const elena = await request(socket, { type: "lookup", query: "Elena from TonX" }, "lookup");
    check(
      'lookup "Elena from TonX" returns Elena\'s dossier',
      elena.type === "dossier" && elena.dossier.name === "Elena Volkova",
      JSON.stringify(elena),
    );

    const missing = await request(socket, { type: "lookup", query: "zzz" }, "lookup miss");
    check(
      'lookup "zzz" returns not_found',
      missing.type === "error" && missing.code === "not_found",
      JSON.stringify(missing),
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

async function intentChecks(socket, relay, deviceToken) {
  const intro = await request(
    socket,
    { type: "utterance", text: "Intro Elena to Alex about Even G2 distribution." },
    "intro plan",
  );
  const [optIn, notionLog] = intro.plan?.items ?? [];
  check(
    'utterance "Intro Elena to Alex about Even G2 distribution." returns the intro plan',
    intro.type === "plan" &&
      intro.plan.title === "Intro Elena -> Alex" &&
      optIn?.action.kind === "TG_OPT_IN" &&
      optIn.action.to === "alexchen" &&
      optIn.action.text === "Want an intro to Elena (TonX) re: Even G2 distribution?" &&
      notionLog?.action.kind === "NOTION_LOG_INTRO",
    JSON.stringify(intro),
  );

  const reverse = await request(
    socket,
    { type: "utterance", text: "Introduce Alex to Elena re: Demo Day slot" },
    "reverse intro plan",
  );
  check(
    'utterance "Introduce Alex to Elena re: Demo Day slot" returns a second plan',
    reverse.type === "plan" &&
      reverse.plan.title === "Intro Alex -> Elena" &&
      reverse.plan.id !== intro.plan?.id,
    JSON.stringify(reverse),
  );

  const whoIs = await request(socket, { type: "utterance", text: "who is Elena" }, "who is");
  check(
    'utterance "who is Elena" returns Elena\'s dossier',
    whoIs.type === "dossier" && whoIs.dossier.name === "Elena Volkova",
    JSON.stringify(whoIs),
  );

  const zed = await request(socket, { type: "utterance", text: "Intro Elena to Zed" }, "zed");
  check(
    'utterance "Intro Elena to Zed" returns not_found naming Zed',
    zed.type === "error" && zed.code === "not_found" && zed.message.includes("Zed"),
    JSON.stringify(zed),
  );

  socket.send({ type: "discard", planId: intro.plan?.id });
  socket.send({ type: "discard", planId: reverse.plan?.id });
  const afterDiscard = await request(socket, { type: "lookup", query: "Alex" }, "after discard");
  check(
    "discard replies nothing",
    afterDiscard.type === "dossier" && afterDiscard.dossier.name === "Alex Chen",
    JSON.stringify(afterDiscard),
  );

  const { socket: second, snapshot } = await helloSocket(relay, deviceToken);
  try {
    check(
      "a second socket's snapshot still has exactly 2 pending intros",
      snapshot.type === "snapshot" && snapshot.radar.pendingIntros.length === 2,
      JSON.stringify(snapshot.radar?.pendingIntros),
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
      ["POST", "/dev/telegram/answer"],
      ["GET", "/dev/crm/rows"],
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
