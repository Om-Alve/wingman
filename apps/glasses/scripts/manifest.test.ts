import { describe, expect, it } from "vitest";
import { buildManifest } from "./manifest.mjs";

const MICROPHONE = {
  name: "g2-microphone",
  desc: "Listens to the conversation you are in so the coach can suggest what to say next.",
};
const CAMERA = {
  name: "camera",
  desc: "Scans a badge or QR code with the phone camera to start a brief on that person.",
};
const NETWORK_DESC =
  "Talks to the Backchannel relay, which writes your briefs, cues, and debriefs.";

const manifestFor = (origin: string) => ({
  package_id: "com.backchannel.coach",
  edition: "202601",
  name: "Backchannel",
  version: "0.1.0",
  min_sdk_version: "0.0.16",
  entrypoint: "index.html",
  permissions: [{ name: "network", desc: NETWORK_DESC, whitelist: [origin] }, MICROPHONE, CAMERA],
  supported_languages: ["en"],
});

const base = { version: "0.1.0", sdkVersion: "0.0.16" };

describe("buildManifest", () => {
  it("whitelists an https relay", () => {
    expect(buildManifest({ ...base, relayUrl: "https://relay.example.com", dev: false })).toEqual({
      ok: true,
      manifest: manifestFor("https://relay.example.com"),
    });
  });

  it("falls back to the local relay for a dev build", () => {
    expect(buildManifest({ ...base, relayUrl: undefined, dev: true })).toEqual({
      ok: true,
      manifest: manifestFor("http://localhost:8787"),
    });
  });

  it("keeps an http relay for a dev build", () => {
    expect(buildManifest({ ...base, relayUrl: "http://192.168.1.20:8787", dev: true })).toEqual({
      ok: true,
      manifest: manifestFor("http://192.168.1.20:8787"),
    });
  });

  it("whitelists only the origin of a relay URL with a port and a path", () => {
    expect(
      buildManifest({ ...base, relayUrl: "https://relay.example.com:8443/coach/", dev: false }),
    ).toEqual({ ok: true, manifest: manifestFor("https://relay.example.com:8443") });
  });

  it("rejects an http relay without --dev", () => {
    expect(buildManifest({ ...base, relayUrl: "http://relay.example.com", dev: false })).toEqual({
      ok: false,
      error:
        "VITE_RELAY_URL is http://relay.example.com, which is not https. A phone cannot use a " +
        "plain http relay outside development. Set an https URL, or pass --dev for a local build.",
    });
  });

  it("rejects a missing relay without --dev", () => {
    expect(buildManifest({ ...base, relayUrl: undefined, dev: false })).toEqual({
      ok: false,
      error:
        "VITE_RELAY_URL is not set. A packed app reaches only the relay in its network whitelist, " +
        "so set VITE_RELAY_URL to the relay's https URL in the root .env. " +
        "Pass --dev to pack a local build against http://localhost:8787.",
    });
  });

  it("rejects a value that is not a URL, even with --dev", () => {
    expect(buildManifest({ ...base, relayUrl: "relay.example.com", dev: true })).toEqual({
      ok: false,
      error: "VITE_RELAY_URL is not a URL: relay.example.com",
    });
  });
});
