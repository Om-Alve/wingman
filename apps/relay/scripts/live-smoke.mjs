import { parseServerMessage } from "@backchannel/shared";
import { check, helloSocket, pairDemo, postJson, request, runSmoke, startRelay } from "./lib.mjs";

const FRAME = new Uint8Array(3200);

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
  } finally {
    for (const socket of sockets) socket.close();
    await relay.stop();
  }
}

await runSmoke(liveChecks);
