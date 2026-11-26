import { createIntroWorkflow, type IntroWorkflow } from "./intros/workflow";
import { createPlanExecution, type PlanExecution } from "./plans/execution";
import type { Services } from "./services";
import { Hub, sessionDeps } from "./ws/hub";

export type WiredRelay = { hub: Hub; workflow: IntroWorkflow; execution: PlanExecution };

export function wireRelay(services: Services): WiredRelay {
  const execution = createPlanExecution({
    plans: services.plans,
    intros: services.intros,
    contacts: services.contacts,
    telegram: services.telegram,
    crm: services.crm,
    calendar: services.calendar,
    debriefs: services.debriefs,
    profile: services.profile,
    conversations: services.conversations,
    now: services.now,
    timeZone: services.timeZone,
    notify: (uid, message) => {
      hub.push(uid, message);
    },
    refreshRadar: async (uid) => {
      await hub.refreshRadar(uid);
    },
  });
  const workflow = createIntroWorkflow({
    intros: services.intros,
    plans: services.plans,
    telegram: services.telegram,
    crm: services.crm,
    llm: services.llm,
    execution,
  });
  const hub = new Hub(sessionDeps(services, execution));
  services.telegram.onOptInAnswer(workflow.answerOptIn);
  services.telegram.onInviteOpened(workflow.openInvite);
  return { hub, workflow, execution };
}
