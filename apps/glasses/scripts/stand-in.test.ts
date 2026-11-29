import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStandIn, renderVoices, startStandIn } from "./stand-in.mjs";

const standIn = {
  name: "Maya Lin",
  role: "Design lead, Figma",
  voice: "aura-2-zeus-en",
  lines: ["What have you built?", "Email me Monday."],
};

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "stand-in-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A speech service that answers each request with the words it was asked to say. */
function speechService(status = 200) {
  const asked: string[] = [];
  const request = (async (_url: unknown, init?: RequestInit) => {
    const { text } = JSON.parse(String(init?.body));
    asked.push(text);
    return new Response(`voice of: ${text}`, { status });
  }) as typeof fetch;
  return { asked, request };
}

describe("readStandIn", () => {
  it("reads the person the demo ships with", () => {
    const shipped = readStandIn();
    expect(shipped.name).toBe("Tim Cook");
    expect(shipped.lines[0]).toBe("Of course. Nice to meet you. What do you do?");
  });

  it("refuses a script with no lines", () => {
    const file = path.join(dir, "empty.json");
    writeFileSync(file, JSON.stringify({ ...standIn, lines: [] }));
    expect(() => readStandIn(file)).toThrow();
  });
});

describe("renderVoices", () => {
  it("renders each line once and leaves a rendered line alone", async () => {
    const service = speechService();
    const options = { standIn, dir, apiKey: "key", request: service.request };

    expect(await renderVoices(options)).toBeNull();
    expect(service.asked).toEqual(["What have you built?", "Email me Monday."]);
    expect(readdirSync(dir)).toHaveLength(2);

    const changed = { ...standIn, lines: ["What have you built?", "Email me Friday."] };
    expect(await renderVoices({ ...options, standIn: changed })).toBeNull();
    expect(service.asked.slice(2)).toEqual(["Email me Friday."]);
  });

  it("says a line that names its own voice with that voice", async () => {
    const models: string[] = [];
    const request = (async (url: unknown) => {
      if (String(url).includes("/speak")) {
        models.push(new URL(String(url)).searchParams.get("model") ?? "");
      }
      return new Response("voice");
    }) as typeof fetch;
    const mixed = { ...standIn, lines: ["Hello.", { text: "Goodbye.", voice: "aura-zeus-en" }] };

    expect(await renderVoices({ standIn: mixed, dir, apiKey: "key", request })).toBeNull();
    expect(models).toEqual(["aura-2-zeus-en", "aura-zeus-en"]);
    const page = await startStandIn({ port: 0, standIn: mixed, dir });
    try {
      const { lines } = await (await fetch(`${page.url}/lines`)).json();
      expect(lines.map((line: { text: string }) => line.text)).toEqual(["Hello.", "Goodbye."]);
      expect(lines.every((line: { audio: string | null }) => line.audio !== null)).toBe(true);
    } finally {
      await page.stop();
    }
  });

  it("says a line again when the recogniser mishears it, and keeps the take heard best", async () => {
    const heard = ["Email knee", "Email me Monday", "never asked"];
    let takes = 0;
    const request = (async (url: unknown) => {
      if (String(url).includes("/listen")) {
        const transcript = heard[takes - 1];
        return Response.json({ results: { channels: [{ alternatives: [{ transcript }] }] } });
      }
      return new Response(`take ${++takes}`);
    }) as typeof fetch;
    const one = { ...standIn, lines: ["Email me Monday."] };

    expect(await renderVoices({ standIn: one, dir, apiKey: "key", request })).toBeNull();
    expect(takes).toBe(2);
    const [file] = readdirSync(dir);
    expect(readFileSync(path.join(dir, file ?? ""), "utf8")).toBe("take 2");
  });

  it("says why when the service refuses, and writes nothing", async () => {
    const service = speechService(402);
    const reason = await renderVoices({ standIn, dir, apiKey: "key", request: service.request });
    expect(reason).toBe("Deepgram answered 402");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("asks for nothing without a key", async () => {
    const service = speechService();
    const reason = await renderVoices({ standIn, dir, apiKey: "", request: service.request });
    expect(reason).toBe("DEEPGRAM_API_KEY is not set");
    expect(service.asked).toEqual([]);
  });
});

describe("the stand-in page", () => {
  it("serves each line with its voice, and no voice for a line that was not rendered", async () => {
    const service = speechService();
    const first = { ...standIn, lines: ["What have you built?"] };
    await renderVoices({ standIn: first, dir, apiKey: "key", request: service.request });
    const page = await startStandIn({ port: 0, standIn, dir });
    try {
      const body = await (await fetch(`${page.url}/lines`)).json();
      expect(body.name).toBe("Maya Lin");
      expect(body.role).toBe("Design lead, Figma");
      expect(body.lines[1]).toEqual({ text: "Email me Monday.", audio: null });
      expect(body.lines[0].text).toBe("What have you built?");

      const voice = await fetch(`${page.url}${body.lines[0].audio}`);
      expect(voice.headers.get("content-type")).toBe("audio/mpeg");
      expect(await voice.text()).toBe("voice of: What have you built?");

      const html = await fetch(page.url);
      expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await html.text()).toContain("Stand-in voice");
    } finally {
      await page.stop();
    }
  });

  it("serves nothing outside its voices", async () => {
    writeFileSync(path.join(dir, "notes.txt"), "private");
    const page = await startStandIn({ port: 0, standIn, dir });
    try {
      expect((await fetch(`${page.url}/audio/notes.txt`)).status).toBe(404);
      expect((await fetch(`${page.url}/audio/..%2Fstand-in.json`)).status).toBe(404);
      expect((await fetch(`${page.url}/lines`, { method: "POST" })).status).toBe(405);
    } finally {
      await page.stop();
    }
  });
});
