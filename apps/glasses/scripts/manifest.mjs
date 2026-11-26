import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEnv } from "vite";

export const GLASSES_DIR = fileURLToPath(new URL("..", import.meta.url));
export const REPO_ROOT = path.resolve(GLASSES_DIR, "../..");
export const MANIFEST_PATH = path.join(GLASSES_DIR, "app.json");
export const DEV_RELAY_URL = "http://localhost:8787";
// `vite build` runs in production mode, so the manifest reads the same env files the build does.
export const BUILD_MODE = "production";

/**
 * @typedef {{ name: "network"; desc: string; whitelist: string[] }
 *   | { name: "g2-microphone" | "camera"; desc: string }} Permission
 */
/**
 * @typedef {{
 *   package_id: string;
 *   edition: "202601";
 *   name: string;
 *   version: string;
 *   min_sdk_version: string;
 *   entrypoint: string;
 *   permissions: Permission[];
 *   supported_languages: string[];
 * }} Manifest
 */
/** @typedef {{ ok: true; manifest: Manifest } | { ok: false; error: string }} ManifestResult */
/** @typedef {{ ok: true; origin: string } | { ok: false; error: string }} OriginResult */

/**
 * The network whitelist holds origins, so a relay URL with a path keeps only its origin.
 * An http relay or none at all only makes sense for a build that never leaves this machine.
 * @param {string | undefined} relayUrl
 * @param {boolean} dev
 * @returns {OriginResult}
 */
function relayOrigin(relayUrl, dev) {
  if (!relayUrl) {
    if (dev) return { ok: true, origin: new URL(DEV_RELAY_URL).origin };
    return {
      ok: false,
      error:
        "VITE_RELAY_URL is not set. A packed app reaches only the relay in its network whitelist, " +
        "so set VITE_RELAY_URL to the relay's https URL in the root .env. " +
        "Pass --dev to pack a local build against http://localhost:8787.",
    };
  }
  if (!URL.canParse(relayUrl)) {
    return { ok: false, error: `VITE_RELAY_URL is not a URL: ${relayUrl}` };
  }
  const url = new URL(relayUrl);
  if (url.protocol === "https:") return { ok: true, origin: url.origin };
  if (url.protocol === "http:" && dev) return { ok: true, origin: url.origin };
  if (url.protocol === "http:") {
    return {
      ok: false,
      error:
        `VITE_RELAY_URL is ${relayUrl}, which is not https. A phone cannot use a plain http relay ` +
        "outside development. Set an https URL, or pass --dev for a local build.",
    };
  }
  return { ok: false, error: `VITE_RELAY_URL must be an http or https URL, got ${relayUrl}` };
}

/**
 * @param {{ relayUrl: string | undefined; version: string; sdkVersion: string; dev: boolean }} input
 * @returns {ManifestResult}
 */
export function buildManifest({ relayUrl, version, sdkVersion, dev }) {
  const relay = relayOrigin(relayUrl, dev);
  if (!relay.ok) return relay;
  return {
    ok: true,
    manifest: {
      package_id: "com.backchannel.coach",
      edition: "202601",
      name: "Backchannel",
      version,
      min_sdk_version: sdkVersion,
      entrypoint: "index.html",
      permissions: [
        {
          name: "network",
          desc: "Talks to the Backchannel relay, which writes your briefs, cues, and debriefs.",
          whitelist: [relay.origin],
        },
        {
          name: "g2-microphone",
          desc: "Listens to the conversation you are in so the coach can suggest what to say next.",
        },
        {
          name: "camera",
          desc: "Scans a badge or QR code with the phone camera to start a brief on that person.",
        },
      ],
      supported_languages: ["en"],
    },
  };
}

/** @param {string} file */
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

export function installedSdkVersion() {
  return String(
    readJson(path.join(GLASSES_DIR, "node_modules/@evenrealities/even_hub_sdk/package.json"))
      .version,
  );
}

/**
 * Builds the manifest from the env and package versions. An invalid one removes app.json, so a
 * stale manifest for another relay cannot be packed by hand.
 * @param {{ dev: boolean }} options
 * @returns {ManifestResult}
 */
export function writeManifest({ dev }) {
  const env = loadEnv(BUILD_MODE, REPO_ROOT, "VITE_");
  const result = buildManifest({
    relayUrl: env.VITE_RELAY_URL,
    version: String(readJson(path.join(GLASSES_DIR, "package.json")).version),
    sdkVersion: installedSdkVersion(),
    dev,
  });
  if (result.ok) writeFileSync(MANIFEST_PATH, `${JSON.stringify(result.manifest, null, 2)}\n`);
  else rmSync(MANIFEST_PATH, { force: true });
  return result;
}

export const devFlag = () => process.argv.slice(2).includes("--dev");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const result = writeManifest({ dev: devFlag() });
  if (!result.ok) {
    console.error(result.error);
    process.exit(2);
  }
  console.log(`Wrote ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);
  console.log(JSON.stringify(result.manifest, null, 2));
}
