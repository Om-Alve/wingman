import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApiErrorSchema,
  ContactResponseSchema,
  ContactsResponseSchema,
  ConversationResponseSchema,
  ConversationsResponseSchema,
  IntrosResponseSchema,
  MeResponseSchema,
  MINIAPP_PATHS,
  miniappContactPath,
  miniappConversationPath,
  OkResponseSchema,
  PairingCodeResponseSchema,
  PlaybookResponseSchema,
  ProfileResponseSchema,
} from "@backchannel/shared";
import { check, helloSocket, postJson, request, runSmoke, startRelay } from "./lib.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const MINIAPP_DIST = join(REPO_ROOT, "apps/miniapp/dist");
const SMOKE_USER = "Smoke Tester";
const SECOND_USER = "Second Tester";
const UTTERANCE = "Intro Elena to Alex about pilots";
const LEAK_MARKER = "@backchannel/miniapp";

function show(...values) {
  return values.map((value) => JSON.stringify(value)).join(" ");
}

function schemaOk(schema, json) {
  return schema.safeParse(json).success;
}

function ensureBuilt() {
  if (existsSync(join(MINIAPP_DIST, "index.html"))) return;
  console.log("mini app not built; running pnpm --filter @backchannel/miniapp build");
  const built = spawnSync("pnpm", ["--filter", "@backchannel/miniapp", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (built.status !== 0) throw new Error(`mini app build exited with ${built.status}`);
}

async function api(relay, method, path, { as = SMOKE_USER, auth, body } = {}) {
  const headers = {};
  const authorization = auth ?? (as === null ? undefined : `dev ${as}`);
  if (authorization !== undefined) headers.Authorization = authorization;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${relay.base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

// fetch normalises dot segments, so traversal probes go over node:http with the raw path.
function rawGet(relay, path) {
  const { hostname, port } = new URL(relay.base);
  return new Promise((resolveResponse, reject) => {
    const req = httpRequest({ hostname, port, path, method: "GET" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolveResponse({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function staticChecks(relay) {
  const page = await fetch(`${relay.base}${MINIAPP_PATHS.app}`);
  const html = await page.text();
  const assetPath = /(?:src|href)="(\/miniapp\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  check(
    "/miniapp/ returns 200 HTML that references /miniapp/assets/",
    page.status === 200 &&
      (page.headers.get("content-type") ?? "").startsWith("text/html") &&
      page.headers.get("cache-control") === "no-cache" &&
      assetPath !== undefined,
    show(page.status, page.headers.get("content-type"), html.slice(0, 200)),
  );

  const asset = await fetch(`${relay.base}${assetPath ?? "/miniapp/assets/missing.js"}`);
  await asset.arrayBuffer();
  check(
    `the referenced asset ${assetPath} returns 200 JavaScript with an immutable cache header`,
    asset.status === 200 &&
      /javascript/.test(asset.headers.get("content-type") ?? "") &&
      /immutable/.test(asset.headers.get("cache-control") ?? ""),
    show(asset.status, asset.headers.get("content-type"), asset.headers.get("cache-control")),
  );

  const target = readFileSync(join(MINIAPP_DIST, "../package.json"), "utf8");
  check(
    `the file a traversal would reach contains ${LEAK_MARKER}, so the probes below can detect a leak`,
    target.includes(LEAK_MARKER),
  );
  for (const path of [
    "/miniapp/../package.json",
    "/miniapp/%2e%2e/package.json",
    "/miniapp/..%2fpackage.json",
    "/miniapp/assets/..%2f..%2fpackage.json",
  ]) {
    const leaked = await rawGet(relay, path);
    check(
      `${path} is 404 and leaks no file`,
      leaked.status === 404 && !leaked.body.includes(LEAK_MARKER),
      show(leaked.status, leaked.body.slice(0, 120)),
    );
  }
}

async function authChecks(relay) {
  const none = await api(relay, "GET", MINIAPP_PATHS.me, { as: null });
  check(
    "me without a header is 401 unauthorized",
    none.status === 401 &&
      none.json.error === "unauthorized" &&
      schemaOk(ApiErrorSchema, none.json),
    show(none),
  );

  const tma = await api(relay, "GET", MINIAPP_PATHS.me, {
    auth: "tma auth_date=1764064800&user=%7B%22id%22%3A1%7D&hash=00",
  });
  check(
    "me with a tma header is 401 when no bot is configured",
    tma.status === 401 && tma.json.error === "unauthorized" && schemaOk(ApiErrorSchema, tma.json),
    show(tma),
  );

  const me = await api(relay, "GET", MINIAPP_PATHS.me);
  const adapterModes = Object.values(me.json.adapters ?? {});
  check(
    "me with the dev header returns the user, 0 devices, and only fake adapters",
    me.status === 200 &&
      schemaOk(MeResponseSchema, me.json) &&
      me.json.user.uid === "dev:smoke-tester" &&
      me.json.user.name === SMOKE_USER &&
      me.json.devices.count === 0 &&
      me.json.devices.lastSeenAtIso === null &&
      me.json.botUsername === null &&
      adapterModes.length > 0 &&
      adapterModes.every((mode) => mode === "fake"),
    show(me),
  );
}

async function pairingChecks(relay) {
  const issued = await api(relay, "POST", MINIAPP_PATHS.pairingCode);
  check(
    "pairing-code returns a 6-digit code",
    issued.status === 200 &&
      schemaOk(PairingCodeResponseSchema, issued.json) &&
      /^\d{6}$/.test(issued.json.code),
    show(issued),
  );

  const paired = await postJson(`${relay.base}/pair`, { code: issued.json.code });
  const after = await api(relay, "GET", MINIAPP_PATHS.me);
  check(
    "POST /pair with that code returns a device token, and me then reports 1 device",
    paired.status === 200 &&
      typeof paired.json.deviceToken === "string" &&
      schemaOk(MeResponseSchema, after.json) &&
      after.json.devices.count === 1 &&
      after.json.devices.lastSeenAtIso !== null,
    show(paired, after.json.devices),
  );
  return paired.json.deviceToken;
}

async function contactChecks(relay) {
  const empty = await api(relay, "GET", MINIAPP_PATHS.contacts);
  check(
    "contacts starts empty",
    empty.status === 200 &&
      schemaOk(ContactsResponseSchema, empty.json) &&
      empty.json.contacts.length === 0,
    show(empty),
  );

  const demo = await api(relay, "POST", MINIAPP_PATHS.demoContacts);
  check(
    "demo-contacts returns Alex Chen and Elena Volkova",
    demo.status === 200 &&
      schemaOk(ContactsResponseSchema, demo.json) &&
      demo.json.contacts.map((contact) => contact.name).join(",") === "Alex Chen,Elena Volkova",
    show(demo),
  );

  const maya = { name: "Maya Patel", company: "Even Realities", telegramHandle: "Maya_K" };
  const created = await api(relay, "POST", MINIAPP_PATHS.contacts, { body: maya });
  const contactId = created.json.contact?.id;
  check(
    "POST contacts with handle Maya_K returns the contact with handle maya_k",
    created.status === 201 &&
      schemaOk(ContactResponseSchema, created.json) &&
      created.json.contact.name === "Maya Patel" &&
      created.json.contact.telegramHandle === "maya_k",
    show(created),
  );

  const duplicate = await api(relay, "POST", MINIAPP_PATHS.contacts, {
    body: { ...maya, name: "Maya Again", telegramHandle: "maya_k" },
  });
  check(
    "posting the same handle again is 409 duplicate_handle",
    duplicate.status === 409 &&
      duplicate.json.error === "duplicate_handle" &&
      schemaOk(ApiErrorSchema, duplicate.json),
    show(duplicate),
  );

  const withAt = await api(relay, "POST", MINIAPP_PATHS.contacts, {
    body: { ...maya, telegramHandle: "@Maya_K" },
  });
  const notJson = await api(relay, "POST", MINIAPP_PATHS.contacts, { body: "{nope" });
  check(
    "an invalid body (a handle with @, or bad JSON) is 400 bad_request",
    [withAt, notJson].every(
      (res) =>
        res.status === 400 &&
        res.json.error === "bad_request" &&
        schemaOk(ApiErrorSchema, res.json),
    ),
    show(withAt, notJson),
  );

  const removed = await api(relay, "DELETE", miniappContactPath(contactId ?? "missing"));
  const again = await api(relay, "DELETE", miniappContactPath(contactId ?? "missing"));
  check(
    "DELETE removes the contact, and DELETE again is 404 not_found",
    removed.status === 200 &&
      schemaOk(OkResponseSchema, removed.json) &&
      again.status === 404 &&
      again.json.error === "not_found" &&
      schemaOk(ApiErrorSchema, again.json),
    show(removed, again),
  );

  const second = await api(relay, "GET", MINIAPP_PATHS.contacts, { as: SECOND_USER });
  check(
    "a second dev user sees none of the first user's contacts",
    second.status === 200 &&
      schemaOk(ContactsResponseSchema, second.json) &&
      second.json.contacts.length === 0,
    show(second),
  );
}

async function socketChecks(relay, deviceToken) {
  const { socket, snapshot } = await helloSocket(relay, deviceToken);
  try {
    check(
      "a WebSocket hello with the Mini App device token gets a snapshot",
      snapshot.type === "snapshot",
      show(snapshot),
    );

    const planned = await request(socket, { type: "utterance", text: UTTERANCE }, "plan");
    const itemIds = planned.plan?.items.map((item) => item.id) ?? [];
    const executed = await request(
      socket,
      { type: "execute", planId: planned.plan?.id, itemIds },
      "executed",
    );
    const intros = await api(relay, "GET", MINIAPP_PATHS.intros);
    check(
      `after "${UTTERANCE}" and execute, intros lists one PENDING_OPT_IN intro`,
      planned.type === "plan" &&
        executed.type === "executed" &&
        intros.status === 200 &&
        schemaOk(IntrosResponseSchema, intros.json) &&
        intros.json.intros.length === 1 &&
        intros.json.intros[0].status === "PENDING_OPT_IN" &&
        intros.json.intros[0].personAName === "Elena Volkova" &&
        intros.json.intros[0].personBName === "Alex Chen",
      show(planned.type, executed, intros),
    );
  } finally {
    socket.close();
  }
}

const LESSON = "Name the person who decides before you ask.";
const SPOKEN = [
  [0, "Hi Tim, I'm Om. I built StudyLoop, a study planner with 1,200 weekly users."],
  [1, "Nice to meet you, Om. Our interns ship real features from week one."],
  [0, "That is what I want. I'll send you the App Store link tonight."],
];

async function nextOfType(socket, type, label) {
  for (;;) {
    const message = await socket.next(label);
    if (message.type === type) return message;
    if (message.type === "error") throw new Error(`${label} failed: ${show(message)}`);
  }
}

// A brief, a scripted conversation, its debrief, and every write executed, on fakes.
async function debriefOnce(relay, deviceToken) {
  const { socket } = await helloSocket(relay, deviceToken);
  try {
    await postJson(`${relay.base}/dev/debrief/lessons`, { lessons: [LESSON] });
    socket.send({ type: "utterance", text: "Tim Cook from Apple, I want an internship" });
    const { brief } = await nextOfType(socket, "brief", "brief");
    await postJson(`${relay.base}/dev/stt/live-script`, {
      segments: SPOKEN.map(([speaker, text], index) => ({
        afterFrames: index + 1,
        speaker,
        text,
        final: true,
        turnEnd: true,
      })),
    });
    const started = await request(socket, { type: "live_start", briefId: brief.id }, "live_start");
    for (let frame = 0; frame < SPOKEN.length; frame++) socket.sendBinary(new Uint8Array(3200));
    for (let heard = 0; heard < SPOKEN.length; heard++) await nextOfType(socket, "heard", "heard");
    socket.send({ type: "live_stop" });
    const { plan } = await nextOfType(socket, "debrief", "debrief");
    socket.send({ type: "execute", planId: plan.id, itemIds: plan.items.map((item) => item.id) });
    const executed = await nextOfType(socket, "executed", "executed");
    return { conversationId: started.conversationId, executed };
  } finally {
    socket.close();
  }
}

async function coachChecks(relay, deviceToken) {
  const profile = await api(relay, "GET", MINIAPP_PATHS.profile);
  check(
    "profile returns the fake wearer's name and a preview of at most 400 characters",
    profile.status === 200 &&
      schemaOk(ProfileResponseSchema, profile.json) &&
      profile.json.profile.name === "Demo Wearer" &&
      profile.json.profile.preview.length <= 400 &&
      profile.json.profile.preview.startsWith("Computer science student") &&
      profile.json.profile.notionUrl === null,
    show(profile),
  );

  const before = await api(relay, "GET", MINIAPP_PATHS.playbook);
  const empty = await api(relay, "GET", MINIAPP_PATHS.conversations);
  check(
    "playbook lists the fake lessons undated, and conversations starts empty",
    before.status === 200 &&
      schemaOk(PlaybookResponseSchema, before.json) &&
      before.json.lessons.length === 2 &&
      before.json.lessons.every((lesson) => lesson.atIso === null) &&
      empty.status === 200 &&
      schemaOk(ConversationsResponseSchema, empty.json) &&
      empty.json.conversations.length === 0,
    show(before, empty),
  );

  const { conversationId, executed } = await debriefOnce(relay, deviceToken);
  const listed = await api(relay, "GET", MINIAPP_PATHS.conversations);
  const detail = await api(relay, "GET", miniappConversationPath(conversationId));
  check(
    "after a debrief is saved, conversations lists it and conversation returns its debrief",
    executed.results.every((result) => result.ok) &&
      schemaOk(ConversationsResponseSchema, listed.json) &&
      listed.json.conversations.length === 1 &&
      listed.json.conversations[0].conversationId === conversationId &&
      listed.json.conversations[0].personName === "Tim Cook" &&
      detail.status === 200 &&
      schemaOk(ConversationResponseSchema, detail.json) &&
      detail.json.conversation.debrief.lessons[0] === LESSON &&
      !JSON.stringify(detail.json).includes("1,200 weekly users"),
    show(executed, listed, detail),
  );

  const stranger = await api(relay, "GET", miniappConversationPath(conversationId), {
    as: SECOND_USER,
  });
  const after = await api(relay, "GET", MINIAPP_PATHS.playbook);
  check(
    "another user gets 404 for that conversation, and the playbook now starts with the dated lesson",
    stranger.status === 404 &&
      schemaOk(ApiErrorSchema, stranger.json) &&
      schemaOk(PlaybookResponseSchema, after.json) &&
      after.json.lessons.length === 3 &&
      after.json.lessons[0].text === `${LESSON} (Tim Cook)` &&
      after.json.lessons[0].atIso !== null,
    show(stranger, after),
  );
}

async function miniappSmoke() {
  ensureBuilt();
  const relay = await startRelay(true, { MINIAPP_DIST });
  try {
    await staticChecks(relay);
    await authChecks(relay);
    const deviceToken = await pairingChecks(relay);
    await contactChecks(relay);
    await socketChecks(relay, deviceToken);
    await coachChecks(relay, deviceToken);
  } finally {
    await relay.stop();
  }
}

await runSmoke(miniappSmoke);
