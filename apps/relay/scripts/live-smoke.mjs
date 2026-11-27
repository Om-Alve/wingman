import { parseServerMessage } from "@backchannel/shared";
import {
  check,
  getJson,
  helloSocket,
  pairDemo,
  postJson,
  request,
  runSmoke,
  startRelay,
  untilBarrier,
} from "./lib.mjs";

const FRAME = new Uint8Array(3200);
const TIM = "Tim Cook from Apple, I want an internship";
// The relay's defaults: a cue waits 250 ms after a turn end, and at least 4 s after the last one.
const DEBOUNCE_MS = 250;
const MIN_GAP_MS = 4_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

async function scriptLive(relay, segments) {
  const scripted = await postJson(`${relay.base}/dev/stt/live-script`, { segments });
  if (!scripted.json.ok) throw new Error(`live script failed: ${show(scripted.json)}`);
}

function sendFrames(socket, count) {
  for (let frame = 0; frame < count; frame++) socket.sendBinary(FRAME);
}

// One frame per scripted segment, each followed by time for its turn to be attributed.
async function speakInTurns(socket, count) {
  for (let frame = 0; frame < count; frame++) {
    socket.sendBinary(FRAME);
    await sleep(DEBOUNCE_MS + 300);
  }
}

async function collect(socket, count, label) {
  const messages = [];
  while (messages.length < count) messages.push(await socket.next(label));
  return messages;
}

async function drain(socket, waitMs) {
  await sleep(waitMs);
  return untilBarrier(socket, "barrier after waiting");
}

async function briefFor(socket, text) {
  socket.send({ type: "utterance", text });
  for (;;) {
    const message = await socket.next("brief");
    if (message.type === "brief") return message.brief;
    if (message.type === "error") throw new Error(`brief failed: ${show(message)}`);
  }
}

const types = (messages) => messages.map((message) => message.type);

const segment = (afterFrames, speaker, text, final = true) => ({
  afterFrames,
  speaker,
  text,
  final,
  turnEnd: final,
});

async function liveChecks() {
  const relay = await startRelay(true);
  const sockets = [];
  try {
    const { deviceToken } = await pairDemo(relay);
    const first = (await helloSocket(relay, deviceToken)).socket;
    sockets.push(first);

    const listening = await request(first, { type: "live_start", briefId: null }, "live_state");
    const conversationId = listening.conversationId;
    check(
      "live_start with no brief replies live_state listening with a conversation id",
      listening.type === "live_state" &&
        listening.state === "listening" &&
        typeof conversationId === "string" &&
        parseServerMessage(JSON.stringify(listening)).ok,
      show(listening),
    );

    await scriptLive(relay, [
      segment(1, 0, "Hi Tim", false),
      segment(2, 0, "Hi Tim, I'm Om."),
      segment(3, 1, "Nice to meet you, Om."),
      segment(4, 1, "What are you working on?"),
      segment(5, 0, "An app for smart glasses."),
    ]);
    await speakInTurns(first, 5);
    const heard = await collect(first, 11, "heard");
    check(
      "scripted segments arrive as heard of unknown speaker, then each finished turn again as me, them, them, me, and each turn of theirs with no cue is told no_cue",
      show(heard.map(({ type, speaker, text, final }) => ({ type, speaker, text, final }))) ===
        show([
          { type: "heard", speaker: "unknown", text: "Hi Tim", final: false },
          { type: "heard", speaker: "unknown", text: "Hi Tim, I'm Om.", final: true },
          { type: "heard", speaker: "me", text: "Hi Tim, I'm Om.", final: true },
          { type: "heard", speaker: "unknown", text: "Nice to meet you, Om.", final: true },
          { type: "heard", speaker: "them", text: "Nice to meet you, Om.", final: true },
          { type: "no_cue" },
          { type: "heard", speaker: "unknown", text: "What are you working on?", final: true },
          { type: "heard", speaker: "them", text: "What are you working on?", final: true },
          { type: "no_cue" },
          { type: "heard", speaker: "unknown", text: "An app for smart glasses.", final: true },
          { type: "heard", speaker: "me", text: "An app for smart glasses.", final: true },
        ]),
      show(heard),
    );

    const ended = await request(first, { type: "live_stop" }, "live_stop");
    check(
      "live_stop replies live_state ended with the same conversation id",
      ended.type === "live_state" &&
        ended.state === "ended" &&
        ended.conversationId === conversationId,
      show(ended),
    );

    const tooShort = await first.next("debrief of a short conversation");
    check(
      "a conversation under 150 characters yields Too short to debrief after its ended state",
      tooShort.type === "error" &&
        tooShort.code === "bad_message" &&
        tooShort.message === "Too short to debrief",
      show(tooShort),
    );

    const noConversation = await request(first, { type: "live_stop" }, "second live_stop");
    check(
      "live_stop with no conversation is a bad_message",
      noConversation.type === "error" &&
        noConversation.code === "bad_message" &&
        noConversation.message === "No conversation",
      show(noConversation),
    );

    const second = await request(first, { type: "live_start", briefId: null }, "second live_start");
    const refused = await request(first, { type: "audio_start" }, "audio_start during live");
    check(
      "a new live_start starts a new conversation, and audio_start during it is refused",
      second.type === "live_state" &&
        second.state === "listening" &&
        second.conversationId !== conversationId &&
        refused.type === "error" &&
        refused.code === "bad_message" &&
        refused.message === "Finish the conversation first",
      show(second, refused),
    );

    first.close();
    await first.closed("first socket close");
    const resumer = (await helloSocket(relay, deviceToken)).socket;
    sockets.push(resumer);
    const resumed = await request(resumer, { type: "live_start", briefId: null }, "resume");
    await scriptLive(relay, [segment(1, 0, "Sorry, where were we?")]);
    sendFrames(resumer, 1);
    const afterResume = await resumer.next("heard after resume");
    check(
      "after the first socket closes, live_start on a new socket resumes the same conversation and it still hears audio",
      resumed.type === "live_state" &&
        resumed.state === "listening" &&
        resumed.conversationId === second.conversationId &&
        afterResume.type === "heard" &&
        afterResume.speaker === "unknown" &&
        afterResume.text === "Sorry, where were we?",
      show(resumed, afterResume),
    );

    const stopped = await request(resumer, { type: "live_stop" }, "live_stop after resume");
    const resumedDebrief = await resumer.next("debrief after resume");
    check(
      "live_stop on the resuming socket ends that conversation, and its debrief answers there",
      stopped.type === "live_state" &&
        stopped.state === "ended" &&
        stopped.conversationId === second.conversationId &&
        resumedDebrief.type === "error" &&
        resumedDebrief.message === "Too short to debrief",
      show(stopped, resumedDebrief),
    );

    await cueChecks(relay, resumer);
    await debriefChecks(relay, resumer);
    await writeChecks(relay, resumer, deviceToken, sockets);
  } finally {
    for (const socket of sockets) socket.close();
    await relay.stop();
  }
}

async function cueChecks(relay, socket) {
  const brief = await briefFor(socket, TIM);
  const angle = brief.angle[0].replace(/^You:\s*/, "");
  const started = await request(socket, { type: "live_start", briefId: brief.id }, "live_start");

  await scriptLive(relay, [
    segment(1, 0, "Hi Tim, I'm Om."),
    segment(2, 1, "What have you built?"),
  ]);
  sendFrames(socket, 2);
  const question = await collect(socket, 4, "heard, heard, heard, cue");
  const cue = question[3];
  check(
    "a scripted question from them yields one cue after it is heard as theirs, from the brief",
    started.type === "live_state" &&
      show(types(question)) === show(["heard", "heard", "heard", "cue"]) &&
      question[2].speaker === "them" &&
      question[2].text === "What have you built?" &&
      cue.cue.kind === "say" &&
      cue.cue.text === angle &&
      parseServerMessage(JSON.stringify(cue)).ok,
    show(question, angle),
  );

  const requested = await request(socket, { type: "cue_request" }, "cue_request");
  check(
    "cue_request inside the gap yields a cue at once",
    requested.type === "cue" && requested.cue.id !== cue.cue.id,
    show(requested),
  );

  await scriptLive(relay, [segment(1, 1, "And what else?"), segment(2, 1, "Any numbers?")]);
  sendFrames(socket, 1);
  await sleep(DEBOUNCE_MS + 300);
  sendFrames(socket, 1);
  const insideGap = await drain(socket, DEBOUNCE_MS + 600);
  const afterGap = await drain(socket, MIN_GAP_MS);
  const seen = insideGap.map((message) =>
    message.type === "cue"
      ? `cue ${message.cue.text}`
      : message.type === "no_cue"
        ? "no_cue"
        : `${message.type} ${message.speaker} ${message.text}`,
  );
  check(
    "two turn ends inside the gap are shown as theirs at once; the cue held for the first is sent when the second ends, the second is told no_cue, and nothing more",
    show(seen) ===
      show([
        "heard unknown And what else?",
        "heard them And what else?",
        "heard unknown Any numbers?",
        "heard them Any numbers?",
        `cue ${brief.ask}`,
        "no_cue",
      ]) && afterGap.length === 0,
    show(insideGap, afterGap),
  );

  await sleep(MIN_GAP_MS);
  await scriptLive(relay, [segment(1, 1, "Anything else?")]);
  sendFrames(socket, 1);
  const heard = await socket.next("heard before live_stop");
  const lastAttributed = await socket.next("the short turn attributed by its trusted voice");
  const stopped = await request(socket, { type: "live_stop" }, "live_stop");
  const afterStop = await drain(socket, DEBOUNCE_MS + 600);
  const noConversation = await request(socket, { type: "cue_request" }, "cue_request after stop");
  check(
    "no cue arrives after live_stop, only the debrief's answer, and cue_request then has no conversation",
    heard.type === "heard" &&
      lastAttributed.type === "heard" &&
      lastAttributed.speaker === "them" &&
      stopped.type === "live_state" &&
      stopped.state === "ended" &&
      show(afterStop) ===
        show([{ type: "error", code: "bad_message", message: "Too short to debrief" }]) &&
      noConversation.type === "error" &&
      noConversation.message === "No conversation",
    show(heard, lastAttributed, stopped, afterStop, noConversation),
  );
}

// Everything up to and including the first message that matches.
async function until(socket, label, matches) {
  const arrived = [];
  for (;;) {
    const message = await socket.next(label);
    arrived.push(message);
    if (matches(message)) return arrived;
  }
}

const CONVERSATION = [
  segment(1, 0, "Hi Tim, I'm Om. I built StudyLoop, a study planner with 1,200 weekly users."),
  segment(2, 1, "Nice to meet you, Om. Our interns ship real features from week one."),
  segment(3, 0, "That is what I want. I'll send you the App Store link tonight."),
  segment(4, 1, "Good. Send it and I'll pass it to the recruiting team."),
];

async function converse(relay, socket) {
  const brief = await briefFor(socket, TIM);
  const started = await request(socket, { type: "live_start", briefId: brief.id }, "live_start");
  await scriptLive(relay, CONVERSATION);
  await speakInTurns(socket, CONVERSATION.length);
  await until(
    socket,
    "the last turn heard as theirs",
    (message) =>
      message.type === "heard" && message.speaker === "them" && message.text.startsWith("Good."),
  );
  await until(socket, "no_cue for the last turn", (message) => message.type === "no_cue");
  socket.send({ type: "live_stop" });
  const afterStop = await until(
    socket,
    "debrief",
    (message) => message.type === "debrief" || message.type === "error",
  );
  return { started, afterStop };
}

async function debriefChecks(relay, socket) {
  const { started, afterStop } = await converse(relay, socket);
  const debrief = afterStop.at(-1);
  check(
    "after live_stop a debrief arrives behind live_state ended, and with the fake bot reaching nobody its plan offers no Telegram recap",
    started.type === "live_state" &&
      show(types(afterStop)) === show(["live_state", "debrief"]) &&
      afterStop[0].state === "ended" &&
      afterStop[0].conversationId === started.conversationId &&
      debrief.debrief.conversationId === started.conversationId &&
      debrief.plan.kind === "DEBRIEF" &&
      debrief.plan.items[0].id === "save_conversation" &&
      show(debrief.plan.items.map((item) => item.id)) ===
        show(["save_conversation", "update_person"]) &&
      parseServerMessage(JSON.stringify(debrief)).ok,
    show(afterStop),
  );

  await request(socket, { type: "live_start", briefId: null }, "short live_start");
  await scriptLive(relay, [segment(1, 0, "Hi there.")]);
  sendFrames(socket, 1);
  await socket.next("heard of the short conversation");
  socket.send({ type: "live_stop" });
  const shortStop = await until(socket, "short debrief", (message) => message.type === "error");
  check(
    "a conversation of one short turn yields Too short to debrief",
    show(types(shortStop)) === show(["live_state", "error"]) &&
      shortStop[1].code === "bad_message" &&
      shortStop[1].message === "Too short to debrief",
    show(shortStop),
  );

  const planId = debrief.plan.id;
  socket.send({ type: "discard", planId });
  const executed = await request(
    socket,
    { type: "execute", planId, itemIds: ["save_conversation"] },
    "execute after discard",
  );
  check(
    "discard drops the debrief plan, so a later execute is not_found",
    executed.type === "error" &&
      executed.code === "not_found" &&
      executed.message === `No plan "${planId}"`,
    show(executed),
  );
}

const LESSON = "Ask who decides before you make the ask.";

async function writeChecks(relay, socket, deviceToken, sockets) {
  const scripted = await postJson(`${relay.base}/dev/debrief/lessons`, { lessons: [LESSON] });
  const reached = await postJson(`${relay.base}/dev/telegram/reach-wearer`, { uid: "demo" });
  check(
    "the dev route makes the demo wearer reachable on the fake bot",
    reached.json.ok === true,
    show(reached.json),
  );
  const { started, afterStop } = await converse(relay, socket);
  const debrief = afterStop.at(-1);
  const itemIds = debrief.plan.items.map((item) => item.id);
  const executed = await request(
    socket,
    { type: "execute", planId: debrief.plan.id, itemIds },
    "execute the debrief plan",
  );
  const pushed = await socket.next("snapshot pushed after the debrief plan");
  check(
    "executing the debrief plan with all four items returns ok for each",
    scripted.json.ok === true &&
      show(itemIds) === show(["save_conversation", "update_person", "add_lessons", "tg_recap"]) &&
      executed.type === "executed" &&
      show(executed.results) === show(itemIds.map((itemId) => ({ itemId, ok: true }))) &&
      pushed.type === "snapshot",
    show(debrief.plan, executed, pushed),
  );

  const coach = (await getJson(`${relay.base}/dev/crm/coach`)).json;
  check(
    "the fake CRM holds one conversation with the transcript turns, one person, and the lesson",
    coach.conversations.length === 1 &&
      show(coach.conversations[0].turns) ===
        show(
          CONVERSATION.map(({ speaker, text }) => ({
            speaker: speaker === 0 ? "me" : "them",
            text,
          })),
        ) &&
      coach.conversations[0].title === "Tim Cook - an internship" &&
      coach.people.length === 1 &&
      coach.people[0].name === "Tim Cook" &&
      coach.lessons.length === 1 &&
      coach.lessons[0].endsWith(`(Tim Cook): ${LESSON}`),
    show(coach),
  );

  const fresh = await helloSocket(relay, deviceToken);
  sockets.push(fresh.socket);
  const recent = fresh.snapshot.radar.recent;
  check(
    "a fresh snapshot lists the conversation in recent",
    recent.length === 1 &&
      recent[0].conversationId === started.conversationId &&
      recent[0].personName === "Tim Cook" &&
      recent[0].outcome === "unclear",
    show(fresh.snapshot),
  );

  const again = await request(
    socket,
    { type: "execute", planId: debrief.plan.id, itemIds },
    "execute the debrief plan again",
  );
  check(
    "executing the debrief plan again answers Already sent",
    again.type === "error" && again.code === "bad_message" && again.message === "Already sent",
    show(again),
  );
}

await runSmoke(liveChecks);
