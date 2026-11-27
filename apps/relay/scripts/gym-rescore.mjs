// Recomputes a gym run's scores and summary from its stored judgments, with no model calls.
import { rescoreMain } from "../src/gym/cli.ts";

rescoreMain(process.argv.slice(2));
