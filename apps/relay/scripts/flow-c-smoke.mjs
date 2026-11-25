import { check, getJson, helloSocket, pairDemo, request, runSmoke, startRelay } from "./lib.mjs";

const TIME_ZONE = "Asia/Dubai";
const DUBAI_OFFSET_HOURS = 4;
const DECK_URL = "https://example.com/deck";
const UTTERANCE = "Great chat with Elena, send her our deck and suggest coffee Thursday at 11";
const ALL_ITEMS = ["tg_message", "notion_save", "gcal_hold"];
const THURSDAY = 4;
const HALF_HOUR_MS = 30 * 60_000;

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

const pad = (value) => String(value).padStart(2, "0");

// Dubai keeps UTC+4 all year, so 11:00 there is always 07:00 UTC.
function nextDubaiThursdayAt11(now) {
  const dubai = new Date(now.getTime() + DUBAI_OFFSET_HOURS * 3_600_000);
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(
      Date.UTC(dubai.getUTCFullYear(), dubai.getUTCMonth(), dubai.getUTCDate() + offset),
    );
    const start = new Date(day.getTime() + (11 - DUBAI_OFFSET_HOURS) * 3_600_000);
    if (day.getUTCDay() === THURSDAY && start > now) {
      const date = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
      return `${date}T11:00:00+04:00`;
    }
  }
  throw new Error("no Thursday within a week");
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

async function lookupElena(socket) {
  return request(socket, { type: "lookup", query: "Elena" }, "lookup Elena");
}

async function records(relay) {
  const [outbox, people, events] = await Promise.all([
    getJson(`${relay.base}/dev/telegram/outbox`),
    getJson(`${relay.base}/dev/crm/people`),
    getJson(`${relay.base}/dev/calendar/events`),
  ]);
  return { outbox: outbox.json.outbox, people: people.json.people, events: events.json.events };
}

async function flowC() {
  const relay = await startRelay(true, { DEFAULT_TIME_ZONE: TIME_ZONE, DECK_URL });
  let socket;
  try {
    const { deviceToken } = await pairDemo(relay);
    socket = (await helloSocket(relay, deviceToken)).socket;
    const before = await lookupElena(socket);

    const expectedStart = nextDubaiThursdayAt11(new Date());
    const first = await plan(socket, UTTERANCE, "follow-up plan");
    const message = itemOf(first.plan, "tg_message")?.action;
    const note = itemOf(first.plan, "notion_save")?.action.note;
    const hold = itemOf(first.plan, "gcal_hold");
    check(
      `utterance "${UTTERANCE}" returns a FOLLOW_UP plan with the message, the CRM save, and a free hold on Thursday 11:00 Dubai for 30 minutes`,
      first.type === "plan" &&
        first.plan.kind === "FOLLOW_UP" &&
        first.plan.title === "Follow up with Elena" &&
        first.plan.items.map((item) => item.id).join(",") === ALL_ITEMS.join(",") &&
        message?.to === "elena_tonx" &&
        message.text.includes(DECK_URL) &&
        hold?.enabled === true &&
        hold.action.free === true &&
        hold.action.startIso === expectedStart &&
        Date.parse(hold.action.endIso) - Date.parse(hold.action.startIso) === HALF_HOUR_MS,
      show(expectedStart, first),
    );

    const sent = await executeAndRefresh(socket, first.plan.id, ALL_ITEMS);
    const afterSend = await records(relay);
    check(
      "execute returns three ok results; the outbox, CRM people, and calendar each have one record",
      sent.executed.type === "executed" &&
        sent.executed.results.length === 3 &&
        sent.executed.results.every((result) => result.ok) &&
        sent.snapshot.type === "snapshot" &&
        afterSend.outbox.length === 1 &&
        afterSend.outbox[0].kind === "message" &&
        afterSend.outbox[0].toHandle === "elena_tonx" &&
        afterSend.outbox[0].text === message.text &&
        afterSend.people.length === 1 &&
        afterSend.people[0].name === "Elena Volkova" &&
        afterSend.people[0].notes.join("|") === note &&
        afterSend.events.length === 1 &&
        afterSend.events[0].title === "Coffee with Elena" &&
        afterSend.events[0].startIso === hold.action.startIso &&
        afterSend.events[0].endIso === hold.action.endIso,
      show(sent, afterSend),
    );

    const after = await lookupElena(socket);
    const today = new Intl.DateTimeFormat("en-US", {
      timeZone: TIME_ZONE,
      month: "short",
      day: "numeric",
    }).format(new Date());
    const expectedTouchpoint = `TG ${today}: "${message.text.slice(0, 40)}..."`;
    check(
      "a lookup for Elena shows the new last touchpoint, the old one first in touchpoints, and the note",
      before.type === "dossier" &&
        after.type === "dossier" &&
        after.dossier.lastTouchpoint === expectedTouchpoint &&
        after.dossier.touchpoints[0] === before.dossier.lastTouchpoint &&
        after.dossier.touchpoints.length === before.dossier.touchpoints.length + 1 &&
        after.dossier.note === note &&
        after.dossier.notionPageId === afterSend.people[0].pageId,
      show(expectedTouchpoint, after),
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
        results.length === 3 &&
        results[0].ok === true &&
        results[1].ok === true &&
        results[2].itemId === "gcal_hold" &&
        results[2].ok === false &&
        results[2].detail === "Slot is no longer free" &&
        afterSecond.events.length === 1,
      show(second, secondSent?.executed, afterSecond.events),
    );

    const zed = await plan(socket, "Follow up with Zed, send the deck", "unknown person");
    check(
      "Follow up with Zed, send the deck returns not_found naming Zed",
      zed.type === "error" && zed.code === "not_found" && zed.message.includes("Zed"),
      show(zed),
    );

    const thanks = await plan(socket, "Tell Alex thanks for the intro", "plan without a time");
    check(
      "Tell Alex thanks for the intro yields tg_message and notion_save and no gcal_hold",
      thanks.type === "plan" &&
        thanks.plan.title === "Follow up with Alex" &&
        thanks.plan.items.map((item) => item.id).join(",") === "tg_message,notion_save",
      show(thanks),
    );
    if (thanks.type === "plan") socket.send({ type: "discard", planId: thanks.plan.id });
  } finally {
    socket?.close();
    await relay.stop();
  }
}

await runSmoke(flowC);
