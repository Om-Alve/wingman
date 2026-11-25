import { SIM_DIR, simArgs, startSim } from "./sim.mjs";

// Pass --path "/?relay=fixture" for fixture data, or pair on the phone page.
const args = simArgs();
const sim = await startSim(args);
console.log(
  `Plugin on ${sim.appUrl}${args.path}. Simulator automation on http://127.0.0.1:${args.automationPort}.`,
);
console.log(`Logs in ${SIM_DIR}. Press Ctrl-C or close the simulator window to stop.`);

await sim.exited;
await sim.stop();
