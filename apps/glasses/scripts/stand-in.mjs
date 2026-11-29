import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { z } from "zod";

// The stand-in plays the other person in a demo recorded alone: a page that says their scripted
// lines through the speakers, so the microphone hears them as it would hear someone in the room.

const PAGE_FILE = fileURLToPath(new URL("./stand-in.html", import.meta.url));
const STAND_IN_FILE = fileURLToPath(new URL("./stand-in.json", import.meta.url));
const ROOT_ENV_FILE = fileURLToPath(new URL("../../../.env", import.meta.url));
const SPEAK_URL = "https://api.deepgram.com/v1/speak";
// smart_format writes an address the way the line does, so the two can be compared.
const LISTEN_URL = "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true";
const SPEAK_TIMEOUT_MS = 20_000;
// The voice does not say a line the same way twice, and now and then swallows or garbles words:
// on Nov 29 one take of "Good. Nice meeting you." came back as "Goodness meeting". So a line is
// said up to this many times, and the take the recogniser hears best is kept.
const TAKES = 3;
const VOICE_FILE = /^\/audio\/([0-9a-f]{16}\.mp3)$/;

const StandInSchema = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  // A Deepgram text-to-speech model, such as aura-2-zeus-en.
  voice: z.string().min(1),
  // The page plays a line by its digit key, so nine at most. A line the voice says badly names
  // another model to say it.
  lines: z
    .array(
      z.union([z.string().min(1), z.object({ text: z.string().min(1), voice: z.string().min(1) })]),
    )
    .min(1)
    .max(9),
});

/** @typedef {z.infer<typeof StandInSchema>} StandIn */

/**
 * Each line with the voice that says it.
 * @param {StandIn} standIn
 */
function spokenLines({ voice, lines }) {
  return lines.map((line) => (typeof line === "string" ? { text: line, voice } : line));
}

/** @param {string} [file] */
export function readStandIn(file = STAND_IN_FILE) {
  return StandInSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

/** The key the relay would use: the environment first, then the repository root .env. */
export function deepgramKey() {
  const fromFile = existsSync(ROOT_ENV_FILE)
    ? parseEnv(readFileSync(ROOT_ENV_FILE, "utf8")).DEEPGRAM_API_KEY
    : undefined;
  return process.env.DEEPGRAM_API_KEY ?? fromFile ?? "";
}

/**
 * Named by the voice and the words, so a changed line is rendered again and an unchanged one
 * sounds the same in every take.
 * @param {string} voice
 * @param {string} text
 */
export function voiceFile(voice, text) {
  return `${createHash("sha256").update(`${voice}\n${text}`).digest("hex").slice(0, 16)}.mp3`;
}

/** @param {string} text */
const wordsOf = (text) => text.toLowerCase().match(/[a-z0-9@']+/g) ?? [];

/**
 * The share of a line's words the recogniser hears in a take, or null when it cannot be asked.
 * @param {{ take: ArrayBuffer; text: string; apiKey: string; request: typeof fetch }} options
 */
async function heardShare({ take, text, apiKey, request }) {
  try {
    const response = await request(LISTEN_URL, {
      method: "POST",
      headers: { authorization: `Token ${apiKey}`, "content-type": "audio/mpeg" },
      body: take,
      signal: AbortSignal.timeout(SPEAK_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const heard = new Set(
      wordsOf((await response.json()).results.channels[0].alternatives[0].transcript),
    );
    const said = wordsOf(text);
    return said.filter((word) => heard.has(word)).length / said.length;
  } catch {
    return null;
  }
}

/**
 * Renders every line that has no file in `dir` yet, keeping of up to TAKES the one heard best.
 * A take that cannot be checked is kept as it is. A line that cannot be rendered stays without a
 * file, and the page says it with the browser's voice.
 * @param {{ standIn: StandIn; dir: string; apiKey: string; request?: typeof fetch }} options
 * @returns {Promise<string | null>} why some lines have no file, or null when every line has one
 */
export async function renderVoices({ standIn, dir, apiKey, request = fetch }) {
  if (apiKey === "") return "DEEPGRAM_API_KEY is not set";
  mkdirSync(dir, { recursive: true });
  const failures = await Promise.all(
    spokenLines(standIn).map(async ({ text, voice }) => {
      const file = path.join(dir, voiceFile(voice, text));
      if (existsSync(file)) return null;
      try {
        /** @type {{ take: ArrayBuffer; share: number } | null} */
        let best = null;
        for (let taken = 0; taken < TAKES && (best === null || best.share < 1); taken++) {
          const response = await request(`${SPEAK_URL}?model=${encodeURIComponent(voice)}`, {
            method: "POST",
            headers: { authorization: `Token ${apiKey}`, "content-type": "application/json" },
            body: JSON.stringify({ text }),
            signal: AbortSignal.timeout(SPEAK_TIMEOUT_MS),
          });
          if (!response.ok) return `Deepgram answered ${response.status}`;
          const take = await response.arrayBuffer();
          const share = (await heardShare({ take, text, apiKey, request })) ?? 1;
          if (best === null || share > best.share) best = { take, share };
        }
        if (best !== null) writeFileSync(file, Buffer.from(best.take));
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }),
  );
  return failures.find((failure) => failure !== null) ?? null;
}

/**
 * Serves the page, its lines, and their rendered voices on 127.0.0.1. Port 0 takes any free port.
 * @param {{ port: number; standIn: StandIn; dir: string }} options
 */
export async function startStandIn({ port, standIn, dir }) {
  const server = createServer((request, response) => {
    /**
     * @param {number} status
     * @param {string} type
     * @param {string | Buffer} body
     */
    const send = (status, type, body) => {
      response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
      response.end(body);
    };
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method !== "GET") return send(405, "text/plain", "GET only");
    if (pathname === "/") return send(200, "text/html; charset=utf-8", readFileSync(PAGE_FILE));
    if (pathname === "/lines") {
      const lines = spokenLines(standIn).map(({ text, voice }) => {
        const file = voiceFile(voice, text);
        return { text, audio: existsSync(path.join(dir, file)) ? `/audio/${file}` : null };
      });
      return send(
        200,
        "application/json",
        JSON.stringify({ name: standIn.name, role: standIn.role, lines }),
      );
    }
    const voice = pathname.match(VOICE_FILE)?.[1];
    if (voice !== undefined && existsSync(path.join(dir, voice))) {
      return send(200, "audio/mpeg", readFileSync(path.join(dir, voice)));
    }
    return send(404, "text/plain", "not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const listening = typeof address === "object" && address !== null ? address.port : port;
  return {
    url: `http://127.0.0.1:${listening}`,
    /** @returns {Promise<void>} */
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
