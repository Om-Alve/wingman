import { describe, expect, it } from "vitest";
import { embeddedSecretNames } from "./secrets.mjs";

const file = (text: string) => ({ path: "assets/index.js", bytes: Buffer.from(text) });

describe("embeddedSecretNames", () => {
  it("names each secret-looking variable whose value is in the build", () => {
    const env = {
      DEMO_API_KEY: "abc123xyz789fake",
      NOTION_TOKEN: "ntn_not_in_build",
      WEBHOOK_SECRET: "whsec_in_build",
      VITE_RELAY_URL: "https://relay.example.com",
    };
    const files = [
      file('const relay = "https://relay.example.com"; const k = "abc123xyz789fake";'),
      file("headers.x = 'whsec_in_build';"),
    ];
    expect(embeddedSecretNames(env, files)).toEqual(["DEMO_API_KEY", "WEBHOOK_SECRET"]);
  });

  it("ignores empty values", () => {
    expect(embeddedSecretNames({ EXA_API_KEY: "" }, [file("anything")])).toEqual([]);
  });
});
