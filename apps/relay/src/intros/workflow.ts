import {
  type IntroRejection,
  normalizeHandle,
  type PlannedAction,
  type WarmIntroRequest,
} from "@backchannel/shared";
import type { PlanExecution } from "../plans/execution";
import type { CrmPort } from "../ports/crm";
import { firstName, type LlmPort } from "../ports/llm";
import type { InviteOpened, OptInAnswer, TelegramPort } from "../ports/telegram";
import type { IntroStore } from "../stores/intros";
import type { PlanStore, StoredPlan } from "../stores/plans";

export type IntroWorkflowDeps = {
  intros: IntroStore;
  plans: PlanStore;
  telegram: TelegramPort;
  crm: CrmPort;
  llm: LlmPort;
  execution: Pick<PlanExecution, "attempt" | "announceIntro">;
};

export type IntroWorkflow = {
  answerOptIn(answer: OptInAnswer): Promise<{ reply: string }>;
  openInvite(event: InviteOpened): Promise<{ reply: string | null }>;
};

type OptInAction = Extract<PlannedAction, { kind: "TG_OPT_IN" }>;

const REJECTION_REPLIES: Record<IntroRejection | "not_found", string> = {
  not_found: "This intro no longer exists.",
  not_sent: "This intro was not sent yet.",
  already_sent: "This intro was already answered.",
  already_resolved: "This intro was already answered.",
};

const INVITE_REPLIES = {
  invalid: "This invite is no longer valid.",
  someoneElse: "This invite is for someone else.",
  alreadySeen: "You have already seen this intro.",
  sendFailed: "Something went wrong. Try the link again.",
} as const;

const BOTH_MESSAGED_REPLY = "Connected. I sent you both an intro.";
const DECLINED_REPLY = "No problem. I will let them know.";

function acceptReply(intro: WarmIntroRequest, personAMessaged: boolean): string {
  if (personAMessaged) return BOTH_MESSAGED_REPLY;
  const handle = intro.personA.telegramHandle;
  const name = firstName(intro.personA);
  return handle === undefined
    ? `Connected. Here is ${name}.`
    : `Connected. Here is ${name}: @${handle}`;
}

// Runs after the status transition has committed, so a failure is logged and never undoes it.
async function settle<T>(label: string, effect: () => Promise<T>): Promise<T | undefined> {
  try {
    return await effect();
  } catch (cause) {
    console.error(`[relay] intro ${label} failed`, cause);
    return undefined;
  }
}

export function createIntroWorkflow(deps: IntroWorkflowDeps): IntroWorkflow {
  const { intros, plans, telegram, crm, llm, execution } = deps;

  function requireIntro(introId: string | null): WarmIntroRequest {
    const intro = introId === null ? null : intros.get(introId);
    if (intro === null) throw new Error("This plan has no intro");
    return intro;
  }

  async function connect(intro: WarmIntroRequest): Promise<string> {
    const { personA, personB, context } = intro;
    const text = await settle("draft", () => llm.draftIntro({ personA, personB, context }));
    let personAMessaged = false;
    if (text !== undefined) {
      const handleB = personB.telegramHandle;
      if (handleB !== undefined) {
        await settle("message to person B", () =>
          telegram.sendMessage({ toHandle: handleB, text }),
        );
      }
      const handleA = personA.telegramHandle;
      if (handleA !== undefined) {
        personAMessaged =
          (await settle("message to person A", async () => {
            if (!(await telegram.canReach(handleA))) return false;
            await telegram.sendMessage({ toHandle: handleA, text });
            return true;
          })) ?? false;
      }
    }
    await recordStatus(intro);
    return acceptReply(intro, personAMessaged);
  }

  async function decline(intro: WarmIntroRequest): Promise<string> {
    await recordStatus(intro);
    return DECLINED_REPLY;
  }

  function optInActionOf(stored: StoredPlan | null): OptInAction | null {
    for (const { action } of stored?.plan.items ?? []) {
      if (action.kind === "TG_OPT_IN") return action;
    }
    return null;
  }

  function isPersonB(intro: WarmIntroRequest, handle: string | undefined): boolean {
    const handleB = intro.personB.telegramHandle;
    return (
      handle !== undefined &&
      handleB !== undefined &&
      normalizeHandle(handle) === normalizeHandle(handleB)
    );
  }

  async function recordStatus({ notionRowId, status }: WarmIntroRequest): Promise<void> {
    if (notionRowId === undefined) return;
    await settle("CRM status", () => crm.setIntroStatus({ rowId: notionRowId, status }));
  }

  async function redeliveredReply(intro: WarmIntroRequest): Promise<string> {
    if (intro.status === "DECLINED") return DECLINED_REPLY;
    const handleA = intro.personA.telegramHandle;
    const reachable = handleA !== undefined && (await telegram.canReach(handleA));
    return acceptReply(intro, reachable);
  }

  return {
    async answerOptIn({ introId, accepted }) {
      const result = intros.apply(introId, { type: accepted ? "accept" : "decline" });
      if (!result.ok) return { reply: REJECTION_REPLIES[result.reason] };
      const { intro, changed } = result;
      if (!changed) return { reply: await redeliveredReply(intro) };

      const reply = accepted ? await connect(intro) : await decline(intro);
      await execution.announceIntro(intro.requesterUid, intro.id);
      return { reply };
    },

    async openInvite({ introId, handle }) {
      const intro = intros.get(introId);
      const stored = intro === null ? null : plans.findByIntro(intro.id);
      const optIn = optInActionOf(stored);
      if (intro === null || stored === null || optIn === null) {
        return { reply: INVITE_REPLIES.invalid };
      }
      if (!isPersonB(intro, handle)) return { reply: INVITE_REPLIES.someoneElse };
      if (intro.status !== "DRAFT") return { reply: INVITE_REPLIES.alreadySeen };

      const context = {
        uid: intro.requesterUid,
        planId: stored.plan.id,
        introId: intro.id,
        contactId: stored.contactId,
      };
      const outcome = await execution.attempt(context, optIn);
      if (!outcome.ok) {
        console.error(`[relay] invite opt-in for intro ${intro.id}: ${outcome.detail}`);
        return { reply: INVITE_REPLIES.sendFailed };
      }
      await recordStatus(requireIntro(intro.id));
      await execution.announceIntro(intro.requesterUid, intro.id);
      return { reply: null };
    },
  };
}
