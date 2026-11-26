import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { createServices } from "../services";
import { fakeDeps } from "../testing";
import { staticTarget } from "./static";

const INDEX_HTML =
  '<!doctype html><html><head><script type="module" src="/miniapp/assets/index-abc123.js"></script></head></html>';
const ASSET_JS = 'console.log("miniapp");';
const IMMUTABLE = "public, max-age=31536000, immutable";

let root: string;
let dist: string;

function appFor(miniappDist: string) {
  const services = createServices(openDatabase(":memory:"), fakeDeps("2026-11-25T10:00:00.000Z"), {
    telegram: null,
    deepgram: null,
    anthropic: null,
    openAiCompat: null,
    exa: null,
    notion: null,
    x: null,
    publicUrl: null,
    timeZone: "Asia/Dubai",
    deckUrl: null,
    researchTimeoutMs: 8_000,
    live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
    demoMeeting: true,
    briefWriter: { provider: "claude" },
  });
  return createApp({
    services,
    startedAt: new Date("2026-11-25T10:00:00.000Z"),
    devRoutes: true,
    telegram: null,
    miniappDist,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "relay-miniapp-"));
  dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), INDEX_HTML);
  writeFileSync(join(dist, "assets", "index-abc123.js"), ASSET_JS);
  writeFileSync(join(dist, "favicon.svg"), "<svg/>");
  writeFileSync(join(root, "secret.txt"), "do not serve");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function get(path: string, miniappDist = dist) {
  const res = await appFor(miniappDist).request(path);
  return {
    status: res.status,
    type: res.headers.get("Content-Type"),
    cache: res.headers.get("Cache-Control"),
    location: res.headers.get("Location"),
    body: await res.text(),
  };
}

describe("mini app static serving", () => {
  test("/miniapp redirects to /miniapp/ and keeps the query", async () => {
    expect(await get("/miniapp")).toMatchObject({ status: 302, location: "/miniapp/" });
    expect(await get("/miniapp?tgWebAppStartParam=x")).toMatchObject({
      status: 302,
      location: "/miniapp/?tgWebAppStartParam=x",
    });
  });

  test("/miniapp/ serves index.html with no-cache", async () => {
    expect(await get("/miniapp/")).toEqual({
      status: 200,
      type: "text/html; charset=utf-8",
      cache: "no-cache",
      location: null,
      body: INDEX_HTML,
    });
  });

  test("an asset is served with a long immutable cache header", async () => {
    expect(await get("/miniapp/assets/index-abc123.js")).toEqual({
      status: 200,
      type: "text/javascript; charset=utf-8",
      cache: IMMUTABLE,
      location: null,
      body: ASSET_JS,
    });
  });

  test("another file at the root of the build is served with no-cache", async () => {
    expect(await get("/miniapp/favicon.svg")).toMatchObject({
      status: 200,
      type: "image/svg+xml; charset=utf-8",
      cache: "no-cache",
      body: "<svg/>",
    });
  });

  test.each(["/miniapp/people", "/miniapp/people/elena-volkova/", "/miniapp/pair?x=1"])(
    "the deep link %s falls back to index.html",
    async (path) => {
      expect(await get(path)).toMatchObject({ status: 200, cache: "no-cache", body: INDEX_HTML });
    },
  );

  test("a missing asset is a JSON 404, not index.html", async () => {
    expect(await get("/miniapp/assets/gone.js")).toMatchObject({
      status: 404,
      body: '{"ok":false,"error":"not_found"}',
    });
  });

  test.each([
    "/miniapp/..%2fsecret.txt",
    "/miniapp/%2e%2e%2fsecret.txt",
    "/miniapp/assets/..%2f..%2fsecret.txt",
    "/miniapp/assets/%2e%2e/%2e%2e/secret.txt",
    "/miniapp/..%5csecret.txt",
    "/miniapp/assets/%E0%A4%A",
  ])("%s is a JSON 404", async (path) => {
    expect(await get(path)).toMatchObject({
      status: 404,
      body: '{"ok":false,"error":"not_found"}',
    });
  });

  test("a double-encoded traversal is only a file name, so it falls back to index.html", async () => {
    expect(await get("/miniapp/%252e%252e%252fsecret.txt")).toMatchObject({
      status: 200,
      body: INDEX_HTML,
    });
  });

  test("a missing build answers 503 miniapp_not_built for the app and its deep links", async () => {
    const missing = join(root, "not-built");
    for (const path of ["/miniapp/", "/miniapp/people", "/miniapp/assets/index-abc123.js"]) {
      expect(await get(path, missing)).toMatchObject({
        status: 503,
        body: '{"ok":false,"error":"miniapp_not_built"}',
      });
    }
  });

  test("a build directory without index.html answers 503", async () => {
    rmSync(join(dist, "index.html"));
    expect(await get("/miniapp/")).toMatchObject({
      status: 503,
      body: '{"ok":false,"error":"miniapp_not_built"}',
    });
  });

  test("the API is never served from the build directory", async () => {
    mkdirSync(join(dist, "api"));
    writeFileSync(join(dist, "api", "me"), "static");
    expect(await get("/miniapp/api/me")).toMatchObject({
      status: 401,
      body: '{"ok":false,"error":"unauthorized"}',
    });
  });
});

describe("staticTarget", () => {
  test.each([
    ["/miniapp/", { kind: "index" }],
    ["/miniapp/api", { kind: "api" }],
    ["/miniapp/api/me", { kind: "api" }],
    ["/miniapp/apiary", { kind: "file_or_index", relativePath: "apiary" }],
    ["/miniapp/assets/a.js", { kind: "asset", relativePath: "assets/a.js" }],
    ["/miniapp//assets//a.js", { kind: "asset", relativePath: "assets/a.js" }],
    ["/miniapp/people/", { kind: "file_or_index", relativePath: "people" }],
    ["/miniapp/a%2Fb", { kind: "file_or_index", relativePath: "a/b" }],
    ["/miniapp/a/../b", { kind: "rejected" }],
    ["/miniapp/./b", { kind: "rejected" }],
    ["/miniapp/a%2F..%2Fb", { kind: "rejected" }],
    ["/miniapp/a%00b", { kind: "rejected" }],
    ["/miniapp/%E0%A4%A", { kind: "rejected" }],
  ])("%s is %o", (path, target) => {
    expect(staticTarget(path)).toEqual(target);
  });
});
