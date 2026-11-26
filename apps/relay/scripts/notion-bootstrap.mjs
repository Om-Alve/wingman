import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { RELAY_DIR } from "../src/config.ts";
import { createNotionClient } from "../src/ports/notion-api.ts";
import { bootstrapNotion, envLines } from "../src/ports/notion-bootstrap.ts";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const token = process.env.NOTION_TOKEN ?? "";
const parentPageId = process.env.NOTION_PARENT_PAGE_ID ?? "";
if (token === "" || parentPageId === "") {
  console.error(
    "notion bootstrap: NOTION_TOKEN and NOTION_PARENT_PAGE_ID must both be set in the repository root .env.",
  );
  process.exit(2);
}

const client = createNotionClient({ token, fetchImpl: fetch });
try {
  const result = await bootstrapNotion(client, parentPageId);
  console.log(
    result.created.length === 0
      ? "notion bootstrap: everything already exists, nothing created."
      : `notion bootstrap: created ${result.created.join(", ")}.`,
  );
  console.log("Add these lines to the repository root .env:");
  for (const line of envLines(result)) console.log(line);
} catch (error) {
  console.error(`notion bootstrap: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
