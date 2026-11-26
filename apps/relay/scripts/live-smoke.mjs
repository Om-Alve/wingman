import { parseServerMessage } from "@backchannel/shared";
import { check, helloSocket, pairDemo, postJson, request, runSmoke, startRelay } from "./lib.mjs";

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

async function collect(socket, count, label) {
  const messages = [];
  while (messages.length < count) messages.push(await socket.next(label));
  return messages;
}

// A lookup is answered at once, so everything that arrives before its dossier was already sent.
async function drain(socket, waitMs) {
  await sleep(waitMs);
  socket.send({ type: "lookup", query: "Elena" });
  const arrived = [];
  for (;;) {
    const message = await socket.next("lookup after waiting");
    if (message.type === "dossier") return arrived;
    arrived.push(message);
  }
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
    sendFrames(first, 5);
    const heard = await collect(first, 5, "heard");
    check(
      "scripted segments arrive as heard in order, the interim before its final, mapped me, them, them, me",
      show(heard.map(({ type, speaker, text, final }) => ({ type, speaker, text, final }))) ===
        show([
          { type: "heard", speaker: "me", text: "Hi Tim", final: false },
          { type: "heard", speaker: "me", text: "Hi Tim, I'm Om.", final: true },
          { type: "heard", speaker: "them", text: "Nice to meet you, Om.", final: true },
          { type: "heard", speaker: "them", text: "What are you working on?", final: true },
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
        afterResume.speaker === "me" &&
        afterResume.text === "Sorry, where were we?",
      show(resumed, afterResume),
    );

    const stopped = await request(resumer, { type: "live_stop" }, "live_stop after resume");
    check(
      "live_stop on the resuming socket ends that conversation",
      stopped.type === "live_state" &&
        stopped.state === "ended" &&
        stopped.conversationId === second.conversationId,
      show(stopped),
    );

    await cueChecks(relay, resumer);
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
  const question = await collect(socket, 3, "heard, heard, cue");
  const cue = question[2];
  check(
    "a scripted question from them yields one cue after its heard, from the brief",
    started.type === "live_state" &&
      show(types(question)) === show(["heard", "heard", "cue"]) &&
      question[1].speaker === "them" &&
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

  await scriptLive(relay, [segment(1, 1, "And what else?")]);
  sendFrames(socket, 1);
  const insideGap = await drain(socket, DEBOUNCE_MS + 600);
  check(
    "a turn end from them inside the gap yields no cue",
    show(types(insideGap)) === show(["heard"]),
    show(insideGap),
  );

  await sleep(MIN_GAP_MS);
  await scriptLive(relay, [segment(1, 1, "Who taught you Swift?"), segment(2, 1, "School?")]);
  sendFrames(socket, 1);
  await sleep(300);
  sendFrames(socket, 1);
  const twoTurns = await drain(socket, DEBOUNCE_MS + 800);
  check(
    "two turn ends from them 300 ms apart yield one cue, not two",
    show(types(twoTurns)) === show(["heard", "cue", "heard"]),
    show(twoTurns),
  );

  await sleep(MIN_GAP_MS);
  await scriptLive(relay, [segment(1, 1, "Anything else?")]);
  sendFrames(socket, 1);
  const heard = await socket.next("heard before live_stop");
  const stopped = await request(socket, { type: "live_stop" }, "live_stop");
  const afterStop = await drain(socket, DEBOUNCE_MS + 600);
  const noConversation = await request(socket, { type: "cue_request" }, "cue_request after stop");
  check(
    "no cue arrives after live_stop, and cue_request then has no conversation",
    heard.type === "heard" &&
      stopped.type === "live_state" &&
      stopped.state === "ended" &&
      afterStop.length === 0 &&
      noConversation.type === "error" &&
      noConversation.message === "No conversation",
    show(heard, stopped, afterStop, noConversation),
  );
}

await runSmoke(liveChecks);
