import type { PlannedAction, ServerMessage } from "@wingman/shared";
import { LINKEDIN_PROFILE } from "../briefs/service";
import type { DebriefService, PendingDebrief } from "../debrief/service";
import { debriefMessage } from "../debrief/telegram-message";
import type { SavedPage } from "../ports/crm";
import type { TelegramPort } from "../ports/telegram";
import type { RecordsFor } from "../records/records";
import type { ConversationStore } from "../stores/conversations";
import type { PlanStore } from "../stores/plans";
import { zonedIso } from "../time-zone";

export type ExecutionContext = { uid: string; planId: string };

export type Outcome = { ok: true } | { ok: false; detail: string };

export type PlanExecutionDeps = {
  plans: PlanStore;
  records: RecordsFor;
  telegram(uid: string): TelegramPort | null;
  debriefs: Pick<DebriefService, "pending" | "drop">;
  conversations: Pick<ConversationStore, "save">;
  now: () => Date;
  timeZone: string;
  refreshRadar(uid: string): Promise<void>;
};

export type PlanExecution = {
  execute(uid: string, planId: string, itemIds: string[]): Promise<ServerMessage>;
};

type ActionOfKind = { [A in PlannedAction as A["kind"]]: A };

type Executors = {
  [K in keyof ActionOfKind]: (
    context: ExecutionContext,
    action: ActionOfKind[K],
  ) => Promise<Outcome>;
};

type ExecutedResults = Extract<ServerMessage, { type: "executed" }>["results"];

const OK: Outcome = { ok: true };
const EXPIRED: Outcome = { ok: false, detail: "Debrief expired" };
const NO_NOTION: Outcome = { ok: false, detail: "Notion is not connected" };
const NO_TELEGRAM: Outcome = { ok: false, detail: "Telegram is not connected" };
const UNKNOWN_PERSON = "Unknown";

export function linkedinUrlOf(brief: PendingDebrief["brief"]): string | null {
  return brief?.sources.find((source) => LINKEDIN_PROFILE.test(source.url))?.url ?? null;
}

export function createPlanExecution(deps: PlanExecutionDeps): PlanExecution {
  const { plans, records, telegram, now, timeZone, refreshRadar } = deps;
  const { debriefs, conversations } = deps;
  // The Notion page each debrief plan saved, so the person's page can link it.
  const savedPages = new Map<string, SavedPage>();

  // A debrief's writes need the transcript and the brief, which only the pending debrief holds.
  async function withDebrief(
    { uid, planId }: ExecutionContext,
    write: (pending: PendingDebrief) => Promise<Outcome>,
  ): Promise<Outcome> {
    const pending = debriefs.pending(uid, planId);
    return pending === null ? EXPIRED : write(pending);
  }

  const executors: Executors = {
    // Without Notion the conversation is kept as the summary afterDebrief saves, which is all
    // the relay keeps of one, so there is no page to write.
    NOTION_SAVE_CONVERSATION: (context, { title }) =>
      withDebrief(context, async ({ brief, goal, debrief, minutes, turns }) => {
        const { pages } = records(context.uid);
        if (pages === null) return OK;
        const page = await pages.saveConversation({
          title,
          person: brief?.person.name ?? "",
          company: brief?.person.company ?? "",
          goal,
          outcome: debrief.outcome,
          dateIso: zonedIso(now(), timeZone),
          minutes,
          debrief,
          turns,
        });
        savedPages.set(context.planId, page);
        return OK;
      }),

    NOTION_UPDATE_PERSON: (context, { name }) =>
      withDebrief(context, async ({ brief, debrief }) => {
        const { pages } = records(context.uid);
        if (pages === null) return NO_NOTION;
        await pages.upsertPerson({
          name,
          company: brief?.person.company ?? "",
          headline: brief?.person.headline ?? "",
          linkedinUrl: linkedinUrlOf(brief),
          lastMetIso: zonedIso(now(), timeZone),
          note: debrief.recap,
          conversationPageId: savedPages.get(context.planId)?.pageId ?? null,
        });
        return OK;
      }),

    NOTION_ADD_LESSONS: (context, { lessons }) =>
      withDebrief(context, async ({ brief, goal }) => {
        const { lessons: playbook, profile } = records(context.uid);
        await playbook.addLessons({
          lessons,
          dateIso: zonedIso(now(), timeZone),
          about: brief?.person.name ?? (goal === "" ? "conversation" : goal),
        });
        profile.invalidatePlaybook(context.uid);
        return OK;
      }),

    TELEGRAM_SEND_DEBRIEF: (context) =>
      withDebrief(context, async (pending) => {
        const port = telegram(context.uid);
        if (port === null) return NO_TELEGRAM;
        await port.send(debriefMessage(pending));
        return OK;
      }),
  };

  function run<K extends PlannedAction["kind"]>(
    context: ExecutionContext,
    kind: K,
    action: ActionOfKind[K],
  ): Promise<Outcome> {
    return executors[kind](context, action);
  }

  async function attempt(context: ExecutionContext, action: PlannedAction): Promise<Outcome> {
    try {
      return await run(context, action.kind, action);
    } catch (cause) {
      return {
        ok: false,
        detail: `Failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      };
    }
  }

  // Runs after the plan's effects have landed, so a failure is logged and never undoes them.
  async function refresh(uid: string): Promise<void> {
    try {
      await refreshRadar(uid);
    } catch (cause) {
      console.error("[relay] radar refresh failed", cause);
    }
  }

  // Whatever the wearer chose to write, the relay keeps the summary the home screen lists.
  async function afterDebrief(uid: string, planId: string, results: ExecutedResults) {
    const pending = debriefs.pending(uid, planId);
    if (pending !== null && results.length > 0) {
      conversations.save({
        conversationId: pending.debrief.conversationId,
        uid,
        personName: pending.brief?.person.name ?? UNKNOWN_PERSON,
        company: pending.brief?.person.company ?? "",
        goal: pending.goal,
        outcome: pending.debrief.outcome,
        atIso: pending.startedAt.toISOString(),
      });
    }
    savedPages.delete(planId);
    debriefs.drop(uid, planId);
    await refresh(uid);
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

      const { plan } = claimed;
      const context: ExecutionContext = { uid, planId };
      const selected = new Set(itemIds);
      const results: ExecutedResults = [];
      for (const item of plan.items) {
        if (!selected.has(item.id)) continue;
        const outcome = await attempt(context, item.action);
        results.push({ itemId: item.id, ...outcome });
      }

      await afterDebrief(uid, planId, results);
      return { type: "executed", planId, results };
    },
  };
}
