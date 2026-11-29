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
    "follow-up",
  );
  check(
    'utterance "Great chat with Elena, send her our deck" returns bad_message, since the coach plans no follow-ups',
    followUp.type === "error" && followUp.code === "bad_message",
    JSON.stringify(followUp),
  );

  socket.send({ type: "discard", planId: "p_unknown" });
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

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function account(relay, token) {
  const res = await fetch(`${relay.base}/me`, { headers: bearer(token) });
  return { status: res.status, json: await res.json() };
}

// A hosted relay as a new wearer meets it: no dev routes, no code, only a name.
async function hostedRelayChecks() {
  const relay = await startRelay(false, { DAILY_BRIEFS: "1", DAILY_LIVE_MINUTES: "5" });
  let socket;
  try {
    const signedUp = await postJson(`${relay.base}/signup`, { name: "Smoke Wearer" });
    const token = signedUp.json.deviceToken;
    check(
      "POST /signup with a name returns a device token",
      signedUp.status === 200 && signedUp.json.ok === true && typeof token === "string",
      JSON.stringify(signedUp),
    );

    const fresh = await account(relay, token);
    check(
      "GET /me shows the name, an empty profile, no Notion sign-in on this relay, and the day's allowance",
      fresh.json.account?.name === "Smoke Wearer" &&
        fresh.json.account.profile === "" &&
        fresh.json.account.notion.state === "unavailable" &&
        JSON.stringify(fresh.json.account.usage) ===
          JSON.stringify([
            { kind: "briefs", used: 0, limit: 1 },
            { kind: "live_minutes", used: 0, limit: 5 },
          ]),
      JSON.stringify(fresh),
    );

    const saved = await fetch(`${relay.base}/me/profile`, {
      method: "PUT",
      headers: { ...bearer(token), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Smoke Wearer", profile: "I build study tools." }),
    });
    const savedJson = await saved.json();
    check(
      "PUT /me/profile saves what the wearer typed about themselves",
      saved.status === 200 && savedJson.account?.profile === "I build study tools.",
      JSON.stringify(savedJson),
    );

    const stranger = await account(relay, "forged-token");
    check(
      "GET /me with an unknown token is unauthorized",
      stranger.status === 401 && stranger.json.error === "unauthorized",
      JSON.stringify(stranger),
    );

    const opened = await helloSocket(relay, token);
    socket = opened.socket;
    check(
      "the token from sign-up opens the glasses' socket, with nothing waiting",
      opened.snapshot.type === "snapshot" && opened.snapshot.radar.recent.length === 0,
      JSON.stringify(opened.snapshot),
    );

    const first = await untilBrief(socket, "Tim Cook from Apple, I want an internship", "brief");
    check(
      "the wearer's first brief of the day is written",
      briefIn(first)?.person.name === "Tim Cook",
      JSON.stringify(first.at(-1)),
    );
    await socket.next("the brief again with its prepared answers");

    const second = await request(
      socket,
      { type: "utterance", text: "Tim Cook from Apple, I want an internship" },
      "second brief",
    );
    check(
      "a brief past the day's allowance is refused with limit_reached",
      second.type === "error" && second.code === "limit_reached",
      JSON.stringify(second),
    );
    const used = await account(relay, token);
    check(
      "GET /me counts the brief that was written",
      used.json.account?.usage[0]?.used === 1,
      JSON.stringify(used.json),
    );

    for (const [method, path] of [
      ["POST", "/dev/pairing-code"],
      ["POST", "/pairing-code"],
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
    socket?.close();
    await relay.stop();
  }
}

await runSmoke(async () => {
  await devRelayChecks();
  await hostedRelayChecks();
});
