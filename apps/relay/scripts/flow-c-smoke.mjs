import { dubaiDayAhead } from "./follow-up-day.mjs";
import {
  check,
  getJson,
  helloSocket,
  pairDemo,
  request,
  runSmoke,
  startRelay,
  untilBrief,
} from "./lib.mjs";

const TIME_ZONE = "Asia/Dubai";
const DECK_URL = "https://example.com/deck";
const ALL_ITEMS = ["notion_save", "gcal_hold"];
const HALF_HOUR_MS = 30 * 60_000;
const { weekday: HOLD_DAY, startIso: HOLD_START } = dubaiDayAhead(new Date());
const UTTERANCE = `Great chat with Elena, send her our deck and suggest coffee ${HOLD_DAY} at 11`;

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

function itemOf(plan, id) {
  return plan?.items.find((item) => item.id === id);
}

async function plan(socket, text, label) {
  return request(socket, { type: "utterance", text }, label);
}

async function executeAndRefresh(socket, planId, itemIds) {
  const executed = await request(socket, { type: "execute", planId, itemIds }, "executed");
  const snapshot = await socket.next("snapshot after execute");
  return { executed, snapshot };
}

// The brief reads the wearer's own record of the person into its history lines.
async function elenaHistory(socket) {
  const messages = await untilBrief(socket, "Elena from TonX", "Elena brief");
  const last = messages.at(-1);
  return last?.type === "brief" ? last.brief.history : null;
}

async function records(relay) {
  const [people, events] = await Promise.all([
    getJson(`${relay.base}/dev/crm/people`),
    getJson(`${relay.base}/dev/calendar/events`),
  ]);
  return { people: people.json.people, events: events.json.events };
}

async function flowC() {
  const relay = await startRelay(true, { DEFAULT_TIME_ZONE: TIME_ZONE, DECK_URL });
  let socket;
  try {
    const { deviceToken } = await pairDemo(relay);
    socket = (await helloSocket(relay, deviceToken)).socket;
    const before = await elenaHistory(socket);

    const expectedStart = HOLD_START;
    const first = await plan(socket, UTTERANCE, "follow-up plan");
    const note = itemOf(first.plan, "notion_save")?.action.note;
    const hold = itemOf(first.plan, "gcal_hold");
    check(
      `utterance "${UTTERANCE}" returns a FOLLOW_UP plan with the CRM save and a free hold on ${HOLD_DAY} 11:00 Dubai for 30 minutes`,
      first.type === "plan" &&
        first.plan.kind === "FOLLOW_UP" &&
        first.plan.title === "Follow up with Elena" &&
        first.plan.items.map((item) => item.id).join(",") === ALL_ITEMS.join(",") &&
        hold?.enabled === true &&
        hold.action.free === true &&
        hold.action.startIso === expectedStart &&
        Date.parse(hold.action.endIso) - Date.parse(hold.action.startIso) === HALF_HOUR_MS,
      show(expectedStart, first),
    );

    const sent = await executeAndRefresh(socket, first.plan.id, ALL_ITEMS);
    const afterSend = await records(relay);
    check(
      "execute returns two ok results; the CRM people and calendar each have one record",
      sent.executed.type === "executed" &&
        sent.executed.results.length === 2 &&
        sent.executed.results.every((result) => result.ok) &&
        sent.snapshot.type === "snapshot" &&
        afterSend.people.length === 1 &&
        afterSend.people[0].name === "Elena Volkova" &&
        afterSend.people[0].notes.join("|") === note &&
        afterSend.events.length === 1 &&
        afterSend.events[0].title === "Coffee with Elena" &&
        afterSend.events[0].startIso === hold.action.startIso &&
        afterSend.events[0].endIso === hold.action.endIso,
      show(sent, afterSend),
    );

    const after = await elenaHistory(socket);
    check(
      "a brief for Elena now shows the saved note after her last touchpoint",
      after?.length === 2 && after[0] === before?.[0] && after[1] === note,
      show(before, after),
    );

    const repeat = await request(
      socket,
      { type: "execute", planId: first.plan.id, itemIds: ALL_ITEMS },
      "repeat execute",
    );
    const afterRepeat = await records(relay);
    check(
      "the same execute again returns Already sent and nothing new is recorded",
      repeat.type === "error" &&
        repeat.message === "Already sent" &&
        JSON.stringify(afterRepeat) === JSON.stringify(afterSend),
      show(repeat, afterRepeat),
    );

    const second = await plan(socket, UTTERANCE, "second follow-up plan");
    const busy = itemOf(second.plan, "gcal_hold");
    const secondSent =
      second.type === "plan" ? await executeAndRefresh(socket, second.plan.id, ALL_ITEMS) : null;
    const results = secondSent?.executed.results ?? [];
    const afterSecond = await records(relay);
    check(
      "a second identical utterance offers the hold disabled with free false, and executing it reports Slot is no longer free",
      busy?.enabled === false &&
        busy.action.free === false &&
        busy.action.startIso === hold.action.startIso &&
        results.length === 2 &&
        results[0].ok === true &&
        results[1].itemId === "gcal_hold" &&
        results[1].ok === false &&
        results[1].detail === "Slot is no longer free" &&
        afterSecond.events.length === 1,
      show(second, secondSent?.executed, afterSecond.events),
    );

    const zed = await plan(socket, "Follow up with Zed, send the deck", "unknown person");
    check(
      "Follow up with Zed, send the deck returns not_found naming Zed",
      zed.type === "error" && zed.code === "not_found" && zed.message.includes("Zed"),
      show(zed),
    );

    const thanks = await plan(socket, "Tell Alex thanks for the advice", "plan without a time");
    check(
      "Tell Alex thanks for the advice yields notion_save and no gcal_hold",
      thanks.type === "plan" &&
        thanks.plan.title === "Follow up with Alex" &&
        thanks.plan.items.map((item) => item.id).join(",") === "notion_save",
      show(thanks),
    );
    if (thanks.type === "plan") socket.send({ type: "discard", planId: thanks.plan.id });
  } finally {
    socket?.close();
    await relay.stop();
  }
}

await runSmoke(flowC);
