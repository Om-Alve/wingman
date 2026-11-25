import {
  type IntroRejection,
  normalizeHandle,
  type PlannedAction,
  type ServerMessage,
  type WarmIntroRequest,
} from "@backchannel/shared";
import type { CrmPort } from "../ports/crm";
import { firstName, type LlmPort } from "../ports/llm";
import type { InviteOpened, OptInAnswer, TelegramPort } from "../ports/telegram";
import type { IntroStore } from "../stores/intros";
import type { PlanStore } from "../stores/plans";

export type IntroWorkflowDeps = {
  intros: IntroStore;
  plans: PlanStore;
  telegram: TelegramPort;
  crm: CrmPort;
  llm: LlmPort;
  notify(uid: string, message: ServerMessage): void;
  refreshRadar(uid: string): Promise<void>;
};

export type IntroWorkflow = {
  execute(uid: string, planId: string, itemIds: string[]): Promise<ServerMessage>;
  answerOptIn(answer: OptInAnswer): Promise<{ reply: string }>;
  openInvite(event: InviteOpened): Promise<{ reply: string | null }>;
};

type Outcome = { ok: true } | { ok: false; detail: string };

type ActionOfKind = { [A in PlannedAction as A["kind"]]: A };

type Executors = {
  [K in keyof ActionOfKind]: (introId: string | null, action: ActionOfKind[K]) => Promise<Outcome>;
};

const OK: Outcome = { ok: true };
const NOT_YET: Outcome = { ok: false, detail: "Not available yet" };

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
  const { intros, plans, telegram, crm, llm, notify, refreshRadar } = deps;

  function requireIntro(introId: string | null): WarmIntroRequest {
    const intro = introId === null ? null : intros.get(introId);
    if (intro === null) throw new Error("This plan has no intro");
    return intro;
  }

  const executors: Executors = {
    TG_OPT_IN: async (introId, { to, text }) => {
      const intro = requireIntro(introId);
      if (!(await telegram.canReach(to))) {
        return {
          ok: false,
          detail: `@${to} has not started the bot. Share ${telegram.inviteLink(intro.id)}`,
        };
      }
      const { messageId } = await telegram.sendOptIn({ introId: intro.id, toHandle: to, text });
      const sent = intros.apply(intro.id, { type: "send" }, { telegramMessageId: messageId });
      return sent.ok ? OK : { ok: false, detail: `Failed: ${sent.reason}` };
    },

    NOTION_LOG_INTRO: async (introId) => {
      const intro = requireIntro(introId);
      const { rowId } = await crm.logIntro({
        introId: intro.id,
        personAName: intro.personA.name,
        personBName: intro.personB.name,
        context: intro.context,
        status: intro.status,
      });
      intros.setNotionRow(intro.id, rowId);
      return OK;
    },

    TG_MESSAGE: async () => NOT_YET,
    NOTION_SAVE_CONTACT: async () => NOT_YET,
    GCAL_HOLD: async () => NOT_YET,
  };

  function run<K extends PlannedAction["kind"]>(
    introId: string | null,
    kind: K,
    action: ActionOfKind[K],
  ): Promise<Outcome> {
    return executors[kind](introId, action);
  }

  async function attempt(introId: string | null, action: PlannedAction): Promise<Outcome> {
    try {
      return await run(introId, action.kind, action);
    } catch (cause) {
      return {
        ok: false,
        detail: `Failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      };
    }
  }

  async function announce(uid: string, introId: string): Promise<void> {
    const summary = intros.summary(introId);
    if (summary !== null) notify(uid, { type: "intro_update", intro: summary });
    await settle("radar refresh", () => refreshRadar(uid));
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

  function optInActionFor(introId: string): ActionOfKind["TG_OPT_IN"] | null {
    const stored = plans.findByIntro(introId);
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
    async execute(uid, planId, itemIds) {
      const claimed = plans.claimForExecution(uid, planId);
      if (claimed === "not_found") {
        return { type: "error", code: "not_found", message: `No plan "${planId}"` };
      }
      if (claimed === "already_executed") {
        return { type: "error", code: "bad_message", message: "Already sent" };
      }

      const { plan, introId } = claimed;
      const selected = new Set(itemIds);
      const results: Extract<ServerMessage, { type: "executed" }>["results"] = [];
      for (const item of plan.items) {
        if (!selected.has(item.id)) continue;
        const outcome = await attempt(introId, item.action);
        results.push({ itemId: item.id, ...outcome });
      }

      if (introId !== null && intros.get(introId)?.status === "PENDING_OPT_IN") {
        await announce(uid, introId);
      }
      return { type: "executed", planId, results };
    },

    async answerOptIn({ introId, accepted }) {
      const result = intros.apply(introId, { type: accepted ? "accept" : "decline" });
      if (!result.ok) return { reply: REJECTION_REPLIES[result.reason] };
      const { intro, changed } = result;
      if (!changed) return { reply: await redeliveredReply(intro) };

      const reply = accepted ? await connect(intro) : await decline(intro);
      await announce(intro.requesterUid, intro.id);
      return { reply };
    },

    async openInvite({ introId, handle }) {
      const intro = intros.get(introId);
      const optIn = intro === null ? null : optInActionFor(intro.id);
      if (intro === null || optIn === null) return { reply: INVITE_REPLIES.invalid };
      if (!isPersonB(intro, handle)) return { reply: INVITE_REPLIES.someoneElse };
      if (intro.status !== "DRAFT") return { reply: INVITE_REPLIES.alreadySeen };

      const outcome = await attempt(intro.id, optIn);
      if (!outcome.ok) {
        console.error(`[relay] invite opt-in for intro ${intro.id}: ${outcome.detail}`);
        return { reply: INVITE_REPLIES.sendFailed };
      }
      await recordStatus(requireIntro(intro.id));
      await announce(intro.requesterUid, intro.id);
      return { reply: null };
    },
  };
}
