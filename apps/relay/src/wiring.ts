import { createIntroWorkflow, type IntroWorkflow } from "./intros/workflow";
import type { Services } from "./services";
import { Hub, sessionDeps } from "./ws/hub";

export function wireRelay(services: Services): { hub: Hub; workflow: IntroWorkflow } {
  const workflow = createIntroWorkflow({
    intros: services.intros,
    plans: services.plans,
    telegram: services.telegram,
    crm: services.crm,
    llm: services.llm,
    notify: (uid, message) => {
      hub.push(uid, message);
    },
    refreshRadar: async (uid) => {
      await hub.refreshRadar(uid);
    },
  });
  const hub = new Hub(sessionDeps(services, workflow));
  services.telegram.onOptInAnswer(workflow.answerOptIn);
  services.telegram.onInviteOpened(workflow.openInvite);
  return { hub, workflow };
}
