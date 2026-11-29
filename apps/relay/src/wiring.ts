import { createPlanExecution, type PlanExecution } from "./plans/execution";
import type { Services } from "./services";
import { Hub, sessionDeps } from "./ws/hub";

export type WiredRelay = { hub: Hub; execution: PlanExecution };

export function wireRelay(services: Services): WiredRelay {
  const execution = createPlanExecution({
    plans: services.plans,
    records: services.records,
    telegram: services.telegram,
    debriefs: services.debriefs,
    conversations: services.conversations,
    now: services.now,
    timeZone: services.timeZone,
    refreshRadar: async (uid) => {
      await hub.refreshRadar(uid);
    },
  });
  const hub = new Hub(sessionDeps(services, execution));
  return { hub, execution };
}
