// Writes gym/scenarios.json from GPT-6 Luna. The set is frozen data: no other script reruns this.
import { generateMain } from "../src/gym/generate.ts";

await generateMain(process.argv.slice(2));
