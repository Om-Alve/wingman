import { defineConfig } from "vite";

// Read VITE_* variables from the repository root .env, where every other variable lives.
export default defineConfig({ envDir: "../.." });
