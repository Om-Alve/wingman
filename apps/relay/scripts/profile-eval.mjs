import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createNotionProfile } from "../src/ports/profile-notion.ts";

const UID = "demo";
const PREVIEW_CHARS = 600;

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`profile eval: config: ${problem}`);
  process.exit(2);
}
const { notion } = parsed.config;
if (notion === null) {
  console.error(
    "profile eval: NOTION_TOKEN and NOTION_PROFILE_PAGE_ID are not set. Add them to the repository root .env, then rerun.",
  );
  process.exit(2);
}

const profile = createNotionProfile({
  token: notion.token,
  profilePageId: notion.profilePageId,
  playbookPageId: notion.playbookPageId,
  wearerName: notion.wearerName,
  fetchImpl: fetch,
  now: () => new Date(),
});

async function timed(label, run) {
  const started = performance.now();
  try {
    const value = await run();
    console.log(`${label}: ${Math.round(performance.now() - started)} ms`);
    return value;
  } catch (error) {
    console.log(
      `${label}: failed after ${Math.round(performance.now() - started)} ms: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

const wearer = await timed("profile", () => profile.wearerProfile(UID));
if (wearer === null) console.log("  The profile page has no text.");
if (wearer) {
  console.log(`  name: ${wearer.name}`);
  console.log(`  ${wearer.summary.length} characters. The first ${PREVIEW_CHARS}:`);
  for (const line of wearer.summary.slice(0, PREVIEW_CHARS).split("\n")) console.log(`  | ${line}`);
}

const lessons = await timed(
  notion.playbookPageId === null ? "playbook (NOTION_PLAYBOOK_PAGE_ID unset)" : "playbook",
  () => profile.playbook(UID),
);
if (lessons !== undefined) {
  if (lessons.length === 0) console.log("  No lessons yet.");
  for (const lesson of lessons) console.log(`  - ${lesson}`);
}

const cached = await timed("profile again, from the 5-minute cache", () =>
  profile.wearerProfile(UID),
);
if (cached !== undefined && wearer !== undefined) {
  console.log(`  same as the first read: ${JSON.stringify(cached) === JSON.stringify(wearer)}`);
}
