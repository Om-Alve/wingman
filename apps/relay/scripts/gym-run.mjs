// Runs the live coach through simulated conversations and judges them. Transcripts are written
// only under gym/runs/, which git ignores.
import { runMain } from "../src/gym/cli.ts";

const silenced = console.log;
console.log = (...args) => {
  if (typeof args[0] === "string" && args[0].startsWith("[relay]")) return;
  silenced(...args);
};
const warned = console.warn;
console.warn = (...args) => {
  if (typeof args[0] === "string" && args[0].startsWith("[relay]")) return;
  warned(...args);
};

await runMain(process.argv.slice(2));
