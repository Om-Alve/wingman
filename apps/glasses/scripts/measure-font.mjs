// Measures how many px each printable ASCII character moves the pen on the lens, in the simulator,
// and prints the table packages/shared/src/lens.ts holds as LENS_ADVANCES. The lens font is
// proportional and the SDK cannot measure or align text, so centring a line needs these. Run it
// again when the simulator is upgraded.
//
//   node scripts/measure-font.mjs
//
// It opens its own simulator window on spare ports and closes it. Each character is drawn 8 and
// 16 times in a row; the difference in the width of the ink, over 8, is its advance, whatever
// space the glyph leaves at its sides. A space is measured between two letters.
import { createServer } from "node:http";
import { decodeRgbaPng, READY_LINE, sleep, startSim, waitForStableLens } from "./sim.mjs";

const PORTS = { vite: 5199, automation: 9899, control: 5197 };
const SHORT = 8;
const LONG = 16;

/** The width of the lit pixels, or 0 when nothing is drawn. @param {Buffer} png */
function inkWidth(png) {
  const { width, rgba } = decodeRgbaPng(png);
  let first = width;
  let last = -1;
  for (let at = 3; at < rgba.length; at += 4) {
    if ((rgba[at] ?? 0) === 0) continue;
    const x = ((at - 3) / 4) % width;
    first = Math.min(first, x);
    last = Math.max(last, x);
  }
  return last < 0 ? 0 : last - first + 1;
}

const printable = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
/** @param {string} char @param {number} count */
const drawn = (char, count) => (char === " " ? `H${" ".repeat(count)}H` : char.repeat(count));
// Two whole lines, to check the table against: a line's ink is narrower than its advances by the
// space its first and last glyphs leave at their sides, a few px.
const CHECKS = ["Wingman", "Hold speak  Tap live  2xTap exit"];
const jobs = [...printable.flatMap((char) => [drawn(char, SHORT), drawn(char, LONG)]), ...CHECKS];

// The page in scripts/measure-font asks here for each string to draw, and gets the next one only
// once the last has been measured.
let handedOut = -1;
let shown = -1;
let measured = -1;
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Content-Type", "application/json");
  if (url.pathname === "/next") {
    while (measured < handedOut) await sleep(10);
    handedOut += 1;
    const text = jobs[handedOut];
    response.end(JSON.stringify(text === undefined ? { done: true } : { id: handedOut, text }));
    return;
  }
  if (url.pathname === "/shown") shown = Number(url.searchParams.get("id"));
  response.end("{}");
});
await new Promise((resolve) => server.listen(PORTS.control, "127.0.0.1", () => resolve(null)));

const control = encodeURIComponent(`http://127.0.0.1:${PORTS.control}`);
const sim = await startSim({
  vitePort: PORTS.vite,
  automationPort: PORTS.automation,
  path: `/scripts/measure-font/index.html?control=${control}&ready=${encodeURIComponent(READY_LINE)}`,
  label: "-measure",
});
try {
  /** @type {number[]} */
  const widths = [];
  for (let id = 0; id < jobs.length; id++) {
    const deadline = Date.now() + 60_000;
    while (shown < id) {
      if (Date.now() > deadline) throw new Error(`the lens never drew string ${id}`);
      await sleep(20);
    }
    widths.push(inkWidth(await waitForStableLens(sim)));
    measured = id;
  }
  const advances = printable.map(
    (_, index) => ((widths[index * 2 + 1] ?? 0) - (widths[index * 2] ?? 0)) / (LONG - SHORT),
  );
  if (!advances.every(Number.isInteger)) {
    throw new Error(`an advance is not a whole number of px: ${advances.join(", ")}`);
  }
  console.log(`const LENS_ADVANCES = [${advances.join(", ")}];`);
  CHECKS.forEach((text, index) => {
    const sum = [...text].reduce(
      (total, char) => total + (advances[char.charCodeAt(0) - 32] ?? 0),
      0,
    );
    console.log(
      `check: "${text}" ink ${widths[printable.length * 2 + index]} px, advances sum to ${sum} px`,
    );
  });
} finally {
  await sim.stop();
  server.close();
}
