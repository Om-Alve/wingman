import { portsFromArgs, SIM_DIR, startSim } from "./sim.mjs";

const ports = portsFromArgs();
const sim = await startSim(ports);
console.log(
  `Plugin on ${sim.appUrl}. Simulator automation on http://127.0.0.1:${ports.automationPort}.`,
);
console.log(`Logs in ${SIM_DIR}. Press Ctrl-C or close the simulator window to stop.`);

await sim.exited;
await sim.stop();
