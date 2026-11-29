import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Each dev server may keep its own optimizer cache, so several can run side by side.
  cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
  plugins: [react(), tailwindcss()],
  server: { host: "127.0.0.1", port: 5400 },
  build: { target: "es2022", rollupOptions: { input: "index.html" } },
});
