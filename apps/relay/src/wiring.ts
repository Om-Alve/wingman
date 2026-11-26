import { createPlanExecution, type PlanExecution } from "./plans/execution";
import type { Services } from "./services";
import { Hub, sessionDeps } from "./ws/hub";

export type WiredRelay = { hub: Hub; execution: PlanExecution };

export function wireRelay(services: Services): WiredRelay {
  const execution = createPlanExecution({
    plans: services.plans,
    contacts: services.contacts,
    telegram: services.telegram,
    crm: services.crm,
    calendar: services.calendar,
    debriefs: services.debriefs,
    profile: services.profile,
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
