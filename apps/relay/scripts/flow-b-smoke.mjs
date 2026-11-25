import {
  check,
  getJson,
  helloSocket,
  pairDemo,
  postJson,
  request,
  runSmoke,
  startRelay,
} from "./lib.mjs";

const UTTERANCE = "Intro Elena to Alex about Even G2 distribution";
const BOTH_MESSAGED = "Connected. I sent you both an intro.";

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

async function outbox(relay) {
  return (await getJson(`${relay.base}/dev/telegram/outbox`)).json.outbox;
}

async function crmRows(relay) {
  return (await getJson(`${relay.base}/dev/crm/rows`)).json.rows;
}

async function answer(relay, introId, accepted) {
  return (await postJson(`${relay.base}/dev/telegram/answer`, { introId, accepted })).json;
}

async function plan(socket) {
  const reply = await request(socket, { type: "utterance", text: UTTERANCE }, "plan");
  if (reply.type !== "plan") throw new Error(`expected a plan: ${JSON.stringify(reply)}`);
  return reply.plan;
}

function execute(socket, planId, itemIds) {
  return request(socket, { type: "execute", planId, itemIds }, "executed");
}

async function sendAndPush(socket, planId, itemIds) {
  const executed = await execute(socket, planId, itemIds);
  const update = await socket.next("intro_update after execute");
  const snapshot = await socket.next("snapshot after execute");
  return { executed, update, snapshot };
}

const FRAME_BYTES = 3200;
const FRAME_COUNT = 12;

async function voicePath(relay, socket) {
  await postJson(`${relay.base}/dev/stt/script`, { transcripts: [UTTERANCE] });
  socket.send({ type: "audio_start" });
  for (let frame = 0; frame < FRAME_COUNT; frame++) {
    socket.sendBinary(new Uint8Array(FRAME_BYTES).fill(frame));
  }
  socket.send({ type: "audio_stop" });
  const interim = await socket.next("interim transcript");
  const final = await socket.next("final transcript");
  const voicePlan = await socket.next("plan after audio_stop");
  check(
    "voice: audio_start, 12 frames, audio_stop yield an interim transcript, the final transcript, then the plan",
    interim.type === "transcript" &&
      interim.final === false &&
      final.type === "transcript" &&
      final.final === true &&
      final.text === UTTERANCE &&
      voicePlan.type === "plan" &&
      voicePlan.plan.title === "Intro Elena -> Alex",
    show(interim, final, voicePlan),
  );

  const last = (await getJson(`${relay.base}/dev/stt/last`)).json;
  check(
    "voice: the fake stt received 12 frames and 38400 bytes",
    last.ok === true && last.frames === FRAME_COUNT && last.bytes === FRAME_COUNT * FRAME_BYTES,
    show(last),
  );

  const idleStop = await request(socket, { type: "audio_stop" }, "audio_stop while idle");
  check(
    "voice: audio_stop with no audio_start returns Not recording",
    idleStop.type === "error" &&
      idleStop.code === "bad_message" &&
      idleStop.message === "Not recording",
    show(idleStop),
  );

  if (voicePlan.type === "plan") socket.send({ type: "discard", planId: voicePlan.plan.id });
}

async function flowB() {
  const relay = await startRelay(true);
  let socket;
  try {
    const { deviceToken } = await pairDemo(relay);
    const opened = await helloSocket(relay, deviceToken);
    socket = opened.socket;
    const connectedBefore = opened.snapshot.radar.connectedToday;

    await voicePath(relay, socket);

    const first = await request(socket, { type: "utterance", text: UTTERANCE }, "plan");
    const itemIds = first.plan?.items.map((item) => item.id) ?? [];
    const optInText = first.plan?.items.find((item) => item.action.kind === "TG_OPT_IN")?.action
      .text;
    check(
      `utterance "${UTTERANCE}" returns a plan`,
      first.type === "plan" && itemIds.length === 2 && optInText !== undefined,
      show(first),
    );

    const sent = await sendAndPush(socket, first.plan.id, itemIds);
    const introId = sent.update.intro?.id;
    check(
      "execute returns two ok results, then intro_update PENDING_OPT_IN and a snapshot with 3 pending",
      sent.executed.type === "executed" &&
        sent.executed.results.length === 2 &&
        sent.executed.results.every((result) => result.ok) &&
        sent.update.type === "intro_update" &&
        sent.update.intro.status === "PENDING_OPT_IN" &&
        sent.snapshot.type === "snapshot" &&
        sent.snapshot.radar.pendingIntros.length === 3,
      show(sent),
    );

    const afterSend = await outbox(relay);
    const rowsAfterSend = await crmRows(relay);
    check(
      "the outbox has one opt_in to alexchen with the intro id and drafted text, the CRM row is PENDING_OPT_IN",
      afterSend.length === 1 &&
        afterSend[0].kind === "opt_in" &&
        afterSend[0].toHandle === "alexchen" &&
        afterSend[0].introId === introId &&
        afterSend[0].text === optInText &&
        rowsAfterSend.length === 1 &&
        rowsAfterSend[0].status === "PENDING_OPT_IN",
      show(afterSend, rowsAfterSend),
    );

    const repeat = await execute(socket, first.plan.id, itemIds);
    const afterRepeat = await outbox(relay);
    check(
      "the same execute again returns Already sent and the outbox still has one entry",
      repeat.type === "error" && repeat.message === "Already sent" && afterRepeat.length === 1,
      show(repeat, afterRepeat),
    );

    const accepted = await answer(relay, introId, true);
    const connected = await socket.next("intro_update after accept");
    const afterAccept = await socket.next("snapshot after accept");
    const acceptOutbox = await outbox(relay);
    const acceptRows = await crmRows(relay);
    const newMessages = acceptOutbox.slice(afterRepeat.length);
    check(
      "accept connects both people, pushes CONNECTED and the snapshot, and flips the CRM row",
      accepted.ok === true &&
        accepted.reply === BOTH_MESSAGED &&
        connected.type === "intro_update" &&
        connected.intro.id === introId &&
        connected.intro.status === "CONNECTED" &&
        afterAccept.type === "snapshot" &&
        afterAccept.radar.pendingIntros.length === 2 &&
        afterAccept.radar.connectedToday === connectedBefore + 1 &&
        newMessages.length === 2 &&
        newMessages.every((entry) => entry.kind === "message") &&
        newMessages.map((entry) => entry.toHandle).join(",") === "alexchen,elena_tonx" &&
        acceptRows[0]?.status === "CONNECTED",
      show(accepted, connected, afterAccept.radar, newMessages, acceptRows),
    );

    const again = await answer(relay, introId, true);
    const afterAgain = await outbox(relay);
    check(
      "answering again returns the same reply and sends nothing",
      again.reply === BOTH_MESSAGED && afterAgain.length === acceptOutbox.length,
      show(again, afterAgain.length),
    );

    const second = await plan(socket);
    const secondSent = await sendAndPush(socket, second.id, ["tg_opt_in", "notion_log"]);
    const secondIntroId = secondSent.update.intro?.id;
    const messagesBeforeDecline = afterAgain.filter((entry) => entry.kind === "message").length;
    const declined = await answer(relay, secondIntroId, false);
    const declinedUpdate = await socket.next("intro_update after decline");
    await socket.next("snapshot after decline");
    const declineOutbox = await outbox(relay);
    const declineRow = (await crmRows(relay)).find((row) => row.introId === secondIntroId);
    check(
      "a second plan declined pushes DECLINED, flips its CRM row, and sends no plain message",
      secondSent.executed.results.every((result) => result.ok) &&
        declined.ok === true &&
        declinedUpdate.type === "intro_update" &&
        declinedUpdate.intro.id === secondIntroId &&
        declinedUpdate.intro.status === "DECLINED" &&
        declineRow?.status === "DECLINED" &&
        declineOutbox.filter((entry) => entry.kind === "message").length === messagesBeforeDecline,
      show(secondSent.executed, declined, declinedUpdate, declineRow),
    );

    const third = await plan(socket);
    const logged = await execute(socket, third.id, ["notion_log"]);
    const probe = await request(socket, { type: "lookup", query: "Alex" }, "lookup after log");
    const fresh = await helloSocket(relay, deviceToken);
    fresh.socket.close();
    const logOutbox = await outbox(relay);
    check(
      "a plan with only notion_log has one ok result, leaves the intro not pending, and sends no opt_in",
      logged.type === "executed" &&
        logged.results.length === 1 &&
        logged.results[0].itemId === "notion_log" &&
        logged.results[0].ok === true &&
        probe.type === "dossier" &&
        fresh.snapshot.radar.pendingIntros.length === afterAccept.radar.pendingIntros.length &&
        logOutbox.length === declineOutbox.length,
      show(logged, probe.type, fresh.snapshot.radar.pendingIntros.length, logOutbox.length),
    );
  } finally {
    socket?.close();
    await relay.stop();
  }
}

await runSmoke(flowB);
