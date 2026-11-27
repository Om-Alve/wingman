// Labels the cues of a replay run again and writes the result as a new run.
import { rejudgeMain } from "../src/gym/cli.ts";

await rejudgeMain(process.argv.slice(2));
