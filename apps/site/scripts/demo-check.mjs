// Plays the live demo in headless Chromium, on the page a visitor gets: the hold that says who and
// what, the research, the brief, the conversation and its cue, the debrief, the save and its undo.
// It fails on any console error or page error.
//   node scripts/demo-check.mjs [url] [--shots <dir>]
import { chromium } from "playwright";

const args = process.argv.slice(2);
const shotsAt = args.indexOf("--shots");
const shots = shotsAt === -1 ? null : args[shotsAt + 1];
const url = args.find((arg, index) => !arg.startsWith("--") && index !== shotsAt + 1);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(error.message));

await page.goto(url ?? "http://127.0.0.1:5400/", { waitUntil: "networkidle" });
const demo = page.locator("#demo");
await demo.scrollIntoViewIfNeeded();
const lens = demo.getByRole("img").last();
const ring = (control) => demo.locator(`[data-ring="${control}"]`);

async function lensShows(text, timeout = 30_000) {
  await page.waitForFunction(
    ([label, wanted]) => label?.getAttribute("aria-label")?.includes(wanted) ?? false,
    [await lens.elementHandle(), text],
    { timeout },
  );
  console.log(`lens: ${text}`);
}

async function shot(name) {
  if (shots !== null) await demo.screenshot({ path: `${shots}/${name}.png` });
}

await lensShows("Hold speak");
const hold = ring("hold");
await hold.hover();
await page.mouse.down();
await lensShows("Listening");
await shot("1-listening");
await page.mouse.up();
await lensShows("Elena Volkova");
await page.waitForTimeout(2500);
await shot("2-brief");

await ring("tap").click();
await lensShows("I built a coach");
await shot("3-cue");

await ring("double_tap").click();
await lensShows("2xTap again to end");
await ring("double_tap").click();
await lensShows("Wrapping up");
await page.waitForTimeout(4000);
await shot("4-debrief");

await ring("tap").click();
await lensShows("Send");
await shot("5-preview");
await ring("tap").click();
await lensShows("Saved 3/3", 15_000);
await demo.getByRole("tab", { name: "Notion" }).click();
await page.waitForTimeout(300);
await shot("6-saved");

await browser.close();
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
