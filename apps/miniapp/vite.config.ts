/// <reference types="vitest/config" />
import preact from "@preact/preset-vite";
import { defineConfig, loadEnv } from "vite";

const ENV_DIR = "../..";
const DEFAULT_RELAY_URL = "http://localhost:8787";

// Node loads this file without a TypeScript loader for workspace packages, so these repeat
// MINIAPP_PATHS from @backchannel/shared. src/config.test.ts keeps them equal.
export const APP_BASE = "/miniapp/";
export const API_PREFIX = "/miniapp/api";

// Read VITE_* variables from the repository root .env, where every other variable lives.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ENV_DIR, "VITE_");
  return {
    base: APP_BASE,
    envDir: ENV_DIR,
    plugins: [preact()],
    server: {
      proxy: {
        [API_PREFIX]: { target: env.VITE_RELAY_URL || DEFAULT_RELAY_URL, changeOrigin: true },
      },
    },
    test: { environment: "happy-dom" },
  };
});
