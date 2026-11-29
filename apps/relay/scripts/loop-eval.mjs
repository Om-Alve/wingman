import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { openDatabase } from "../src/db/database.ts";
import { cryptoRandom } from "../src/pairing/pairing.ts";
import { createPlanExecution } from "../src/plans/execution.ts";
import { createNotionClient, listChildren } from "../src/ports/notion-api.ts";
import { createServices } from "../src/services.ts";

// The dev wearer, whose records are the Notion pages .env names.
const UID = "demo";
const TEST_PREFIX = "[test] ";
const FIRST = {
  person: "Satya Nadella",
  company: "Microsoft",
  goal: "pitch a developer tool for agents",
};
const SECOND = { person: "Tim Cook", company: "Apple", goal: "get an internship" };
const FRAME = new Uint8Array(3200);

// The wearer speaks first, so speaker 0 is the wearer.
const CONVERSATION = [
  [0, "Hi Satya, I'm Om. Thanks for the keynote on agents this morning."],
  [1, "Thanks, Om. What are you working on?"],
  [
    0,
    "I build developer tools for AI agents. My tool records every step an agent takes and replays it, so you can debug a failed run like a unit test.",
  ],
  [1, "Interesting. Who uses it today?"],
  [
    0,
    "Three teams at TurboML run it in CI, and it caught a regression in our inference service last week.",
  ],
  [1, "That is a small sample. Why wouldn't GitHub just build this into Copilot next quarter?"],
  [
    0,
    "Well, I think we are faster, and we really care about agents, so we would just keep shipping.",
  ],
  [1, "Speed is not a moat. What do you know about agent failures that we don't?"],
  [0, "Honestly, I am not sure yet. We have mostly looked at our own runs."],
  [
    1,
    "Fair enough. Collect failure data from a few outside teams, then talk to Priya Raman on the Copilot extensibility team. I'll put you in touch by email.",
  ],
  [
    0,
    "Thank you, that would be great. I'll send you a one-page summary with the replay demo by Friday.",
  ],
  [1, "Good. Keep it short and lead with the data."],
];

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`loop eval: config: ${problem}`);
  process.exit(2);
}
const { config } = parsed;

const db = openDatabase(":memory:");
const services = createServices(
  db,
  { now: () => new Date(), newId: randomUUID, ...cryptoRandom },
  { ...config, deepgram: null },
);
const modes = services.adapterModes;
const notLive = ["llm", "profile", "crm"].filter((port) => modes[port] !== "live");
if (notLive.length > 0 || config.notion === null) {
  console.error(
    `loop eval: needs live llm, profile, and crm adapters; ${notLive.join(", ")} ${notLive.length === 1 ? "is" : "are"} fake. Set ANTHROPIC_API_KEY, NOTION_TOKEN, NOTION_PROFILE_PAGE_ID, NOTION_PLAYBOOK_PAGE_ID, and both Notion data source ids in the repository root .env.`,
  );
  process.exit(2);
}
const notion = createNotionClient({ token: config.notion.token, fetchImpl: fetch });
const playbookPageId = config.notion.playbookPageId;

const ms = (started) => Math.round(performance.now() - started);
const timings = [];

function heading(text) {
  console.log(`\n== ${text}`);
}

function lines(title, items) {
  console.log(title);
  for (const item of items.length === 0 ? ["(none)"] : items) console.log(`  - ${item}`);
}

async function brief(intent, label) {
  let found = null;
  const started = performance.now();
  await services.briefs.run(
    UID,
    { kind: "BRIEF", ...intent },
    (message) => {
      if (message.type === "brief") found = message.brief;
    },
    new AbortController().signal,
  );
  const elapsed = ms(started);
  timings.push([`${label} brief`, elapsed]);
  if (found === null) throw new Error(`no brief for ${intent.person}`);
  console.log(
    `${intent.person} at ${intent.company}, goal "${intent.goal}": ${elapsed} ms, coverage ${found.coverage}`,
  );
  return found;
}

function propertyValue(property) {
  switch (property.type) {
    case "title":
      return property.title.map((part) => part.plain_text).join("");
    case "rich_text":
      return property.rich_text.map((part) => part.plain_text).join("");
    case "select":
      return property.select?.name ?? "";
    case "date":
      return property.date?.start ?? "";
    case "number":
      return String(property.number);
    case "url":
      return property.url ?? "";
    default:
      return `(${property.type})`;
  }
}

const created = { conversation: null, person: null, lessonBlocks: [] };

function timedCrm(crm) {
  const timed = (name, run) => async (input) => {
    const started = performance.now();
    try {
      return await run(input);
    } finally {
      timings.push([`notion ${name}`, ms(started)]);
    }
  };
  return {
    ...crm,
    saveConversation: timed("saveConversation", async (input) => {
      const page = await crm.saveConversation({ ...input, title: `${TEST_PREFIX}${input.title}` });
      created.conversation = page;
      return page;
    }),
    upsertPerson: timed("upsertPerson", async (input) => {
      const page = await crm.upsertPerson({ ...input, name: `${TEST_PREFIX}${input.name}` });
      created.person = page;
      return page;
    }),
    addLessons: timed("addLessons", (input) => crm.addLessons(input)),
  };
}

async function playbookBlocks() {
  return (await listChildren(notion, playbookPageId)).filter(
    (block) => block.type === "bulleted_list_item",
  );
}

async function cleanUp() {
  heading("f. Clean up");
  for (const [label, page] of [
    ["conversation", created.conversation],
    ["person", created.person],
  ]) {
    if (page === null) continue;
    await notion.patch(`/pages/${page.pageId}`, { in_trash: true });
    const after = await notion.get(`/pages/${page.pageId}`);
    console.log(`${label} page ${page.pageId}: in_trash ${after.in_trash}`);
  }
  for (const block of created.lessonBlocks) {
    await notion.delete(`/blocks/${block.id}`);
    console.log(`playbook line deleted: ${block.text}`);
  }
  const remaining = await playbookBlocks();
  const leftover = remaining.filter((block) =>
    created.lessonBlocks.some((added) => added.id === block.id),
  );
  const testPages = [];
  for (const dataSourceId of [
    config.notion.conversationsDataSourceId,
    config.notion.peopleDataSourceId,
  ]) {
    const query = await notion.post(`/data_sources/${dataSourceId}/query`, {
      filter: { property: "Name", title: { starts_with: "[test]" } },
      page_size: 10,
    });
    testPages.push(...query.results.map((page) => page.id));
  }
  console.log(
    `after cleanup: ${testPages.length} [test] pages in Conversations and People, ${leftover.length} added playbook lines left, ${remaining.length} playbook lines in all`,
  );
  return testPages.length === 0 && leftover.length === 0;
}

async function run() {
  heading("a. First brief");
  const first = await brief(FIRST, "first");
  lines("Lessons:", first.lessons);

  heading("b. Conversation, twelve final segments");
  const sent = [];
  const { conversationId } = services.live.start(UID, first.id, {
    send: (message) => sent.push(message),
  });
  services.fakes.stt.scriptLive(
    CONVERSATION.map(([speaker, text], index) => ({
      afterFrames: index + 1,
      speaker,
      text,
      final: true,
      turnEnd: true,
    })),
  );
  for (let turn = 0; turn < CONVERSATION.length; turn++) {
    services.live.write(UID, FRAME);
    await new Promise((resolveTurn) => setTimeout(resolveTurn, 2_500));
  }
  services.live.stop(UID);
  const heard = sent.filter((message) => message.type === "heard");
  console.log(
    `${heard.length} final segments heard as ${heard.map((message) => message.speaker).join(" ")}`,
  );
  lines(
    "Cues shown:",
    sent
      .filter((message) => message.type === "cue")
      .map(({ cue }) => `${cue.kind.toUpperCase()}: ${cue.text}`),
  );

  heading("c. Debrief");
  let answer = null;
  const debriefStarted = performance.now();
  await services.debriefs.run(
    UID,
    conversationId,
    (message) => {
      answer = message;
    },
    new AbortController().signal,
  );
  timings.push(["debrief", ms(debriefStarted)]);
  if (answer?.type !== "debrief") throw new Error(`no debrief: ${JSON.stringify(answer)}`);
  const { debrief, plan } = answer;
  console.log(`Outcome: ${debrief.outcome}`);
  console.log(`Recap: ${debrief.recap}`);
  lines("Went well:", debrief.wentWell);
  lines("Do differently:", debrief.improve);
  lines(
    "Promised:",
    debrief.commitments.map(({ owner, text }) => `${owner}: ${text}`),
  );
  console.log(`Next step: ${debrief.nextStep}`);
  lines("Lessons:", debrief.lessons);
  console.log(`Plan "${plan.title}" (${plan.kind}):`);
  for (const item of plan.items) console.log(`  ${item.id}: ${JSON.stringify(item.action)}`);

  heading("d. Writes");
  const liveKinds = new Set([
    "NOTION_SAVE_CONVERSATION",
    "NOTION_UPDATE_PERSON",
    "NOTION_ADD_LESSONS",
  ]);
  const itemIds = plan.items
    .filter((item) => liveKinds.has(item.action.kind))
    .map((item) => item.id);
  const before = new Set((await playbookBlocks()).map((block) => block.id));
  const execution = createPlanExecution({
    plans: services.plans,
    contacts: services.contacts,
    records: (uid) => {
      const records = services.records(uid);
      const crm = timedCrm({ ...records.pages, ...records.lessons });
      return { profile: records.profile, lessons: crm, pages: crm };
    },
    calendar: services.calendar,
    debriefs: services.debriefs,
    conversations: services.conversations,
    now: services.now,
    timeZone: services.timeZone,
    refreshRadar: async () => undefined,
  });
  const executed = await execution.execute(UID, plan.id, itemIds);
  for (const result of executed.results ?? []) {
    console.log(`  ${result.itemId}: ${result.ok ? "ok" : `failed, ${result.detail}`}`);
  }
  const after = await playbookBlocks();
  created.lessonBlocks = after.filter((block) => !before.has(block.id));
  console.log(`Conversation page: ${created.conversation?.url ?? "(none)"}`);
  console.log(`Person page: ${created.person?.url ?? "(none)"}`);
  if (created.conversation !== null) {
    const page = await notion.get(`/pages/${created.conversation.pageId}`);
    console.log("Conversation properties:");
    for (const [name, property] of Object.entries(page.properties)) {
      console.log(`  ${name}: ${propertyValue(property)}`);
    }
    const body = await listChildren(notion, created.conversation.pageId);
    console.log("First twelve body lines:");
    for (const block of body.slice(0, 12)) console.log(`  [${block.type}] ${block.text}`);
    console.log(`Body blocks: ${body.length}`);
  }
  lines(
    "Playbook, last lines:",
    after.slice(-4).map((block) => block.text),
  );

  heading("e. Second brief, a different person");
  const second = await brief(SECOND, "second");
  lines("Lessons:", second.lessons);
  const written = created.lessonBlocks.map((block) => block.text);
  const quoted = second.lessons.filter((lesson) =>
    written.some((line) => line === lesson || line.includes(lesson) || lesson.includes(line)),
  );
  return { quoted, written, second };
}

let passed = false;
let cleaned = false;
try {
  const { quoted, written, second } = await run();
  passed = quoted.length > 0;
  heading(passed ? "PASS" : "FAIL");
  if (passed) console.log(`The second brief quotes: ${quoted.join(" | ")}`);
  else {
    lines("Written in step d:", written);
    lines("Second brief lessons:", second.lessons);
  }
} catch (error) {
  heading("FAIL");
  console.log(error instanceof Error ? error.message : String(error));
} finally {
  cleaned = await cleanUp().catch((error) => {
    console.log(`cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  });
  db.close();
}

heading("Timings");
for (const [label, elapsed] of timings) console.log(`  ${label}: ${elapsed} ms`);
console.log(
  `\nloop eval: ${passed ? "PASS" : "FAIL"}, cleanup ${cleaned ? "clean" : "INCOMPLETE"}`,
);
process.exit(passed && cleaned ? 0 : 1);
