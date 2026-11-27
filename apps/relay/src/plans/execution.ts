import type {
  ActionPlan,
  ContactDossier,
  ContactSource,
  PlannedAction,
  ServerMessage,
} from "@backchannel/shared";
import { LINKEDIN_PROFILE } from "../briefs/service";
import type { DebriefService, PendingDebrief } from "../debrief/service";
import type { CalendarPort } from "../ports/calendar";
import type { CrmPort, SavedPage } from "../ports/crm";
import type { ProfilePort } from "../ports/research";
import type { TelegramPort } from "../ports/telegram";
import type { ContactStore } from "../stores/contacts";
import type { ConversationStore } from "../stores/conversations";
import type { ClaimedPlan, PlanStore } from "../stores/plans";
import { monthDay, zonedIso } from "../time-zone";

export type ExecutionContext = {
  uid: string;
  planId: string;
  contactId: string | null;
};

export type Outcome = { ok: true } | { ok: false; detail: string };

export type PlanExecutionDeps = {
  plans: PlanStore;
  contacts: ContactStore;
  telegram: TelegramPort;
  crm: CrmPort;
  calendar: CalendarPort;
  debriefs: Pick<DebriefService, "pending" | "drop">;
  profile: Pick<ProfilePort, "invalidatePlaybook">;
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

type AfterExecute = {
  [K in ActionPlan["kind"]]: (
    uid: string,
    claimed: ClaimedPlan,
    results: ExecutedResults,
  ) => Promise<void>;
};

const OK: Outcome = { ok: true };
const notYet = async (): Promise<Outcome> => ({ ok: false, detail: "Not available yet" });
const EXPIRED: Outcome = { ok: false, detail: "Debrief expired" };
const UNKNOWN_PERSON = "Unknown";
const TOUCHPOINT_QUOTE_CHARS = 40;

function withSource(sources: readonly ContactSource[], source: ContactSource): ContactSource[] {
  return sources.includes(source) ? [...sources] : [...sources, source];
}

function quoted(text: string): string {
  return text.length <= TOUCHPOINT_QUOTE_CHARS
    ? text
    : `${text.slice(0, TOUCHPOINT_QUOTE_CHARS)}...`;
}

function afterTelegramMessage(
  person: ContactDossier,
  text: string,
  sentAt: Date,
  timeZone: string,
): ContactDossier {
  return {
    ...person,
    lastTouchpoint: `TG ${monthDay(sentAt, timeZone)}: "${quoted(text)}"`,
    touchpoints: [person.lastTouchpoint, ...person.touchpoints],
    sources: withSource(person.sources, "telegram"),
  };
}

function afterCrmSave(person: ContactDossier, pageId: string, note: string): ContactDossier {
  return { ...person, notionPageId: pageId, note, sources: withSource(person.sources, "notion") };
}

export function linkedinUrlOf(brief: PendingDebrief["brief"]): string | null {
  return brief?.sources.find((source) => LINKEDIN_PROFILE.test(source.url))?.url ?? null;
}

export function createPlanExecution(deps: PlanExecutionDeps): PlanExecution {
  const { plans, contacts, telegram, crm, calendar, now, timeZone, refreshRadar } = deps;
  const { debriefs, profile, conversations } = deps;
  // The Notion page each debrief plan saved, until the plan finishes.
  const savedPages = new Map<string, SavedPage>();

  // A debrief's writes need the transcript and the brief, which only the pending debrief holds.
  async function withDebrief(
    { uid, planId }: ExecutionContext,
    write: (pending: PendingDebrief) => Promise<Outcome>,
  ): Promise<Outcome> {
    const pending = debriefs.pending(uid, planId);
    return pending === null ? EXPIRED : write(pending);
  }

  function requireContact(uid: string, contactId: string | null): ContactDossier {
    const person = contactId === null ? null : contacts.getById(uid, contactId);
    if (person === null) throw new Error("This plan has no contact");
    return person;
  }

  const executors: Executors = {
    TG_MESSAGE: async ({ uid, contactId }, { to, text }) => {
      const person = requireContact(uid, contactId);
      if (!(await telegram.canReach(to))) {
        return { ok: false, detail: `@${to} has not started the bot` };
      }
      await telegram.sendMessage({ toHandle: to, text });
      contacts.upsert(uid, afterTelegramMessage(person, text, now(), timeZone));
      return OK;
    },

    NOTION_SAVE_CONTACT: async ({ uid, contactId }, { name, note }) => {
      const person = requireContact(uid, contactId);
      const { pageId } = await crm.savePerson({
        name,
        company: person.company,
        telegramHandle: person.telegramHandle,
        note,
        existingPageId: person.notionPageId,
      });
      contacts.upsert(uid, afterCrmSave(person, pageId, note));
      return OK;
    },

    GCAL_HOLD: async ({ uid, contactId }, { title, startIso, endIso }) => {
      const person = requireContact(uid, contactId);
      if (!(await calendar.isFree(uid, startIso, endIso))) {
        return { ok: false, detail: "Slot is no longer free" };
      }
      const attendee = person.email === undefined ? {} : { attendeeEmail: person.email };
      await calendar.hold(uid, { title, startIso, endIso, ...attendee });
      return OK;
    },

    NOTION_SAVE_CONVERSATION: (context, { title }) =>
      withDebrief(context, async ({ brief, goal, debrief, minutes, turns }) => {
        const page = await crm.saveConversation({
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
        await crm.upsertPerson({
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
        await crm.addLessons({
          lessons,
          dateIso: zonedIso(now(), timeZone),
          about: brief?.person.name ?? (goal === "" ? "conversation" : goal),
        });
        profile.invalidatePlaybook();
        return OK;
      }),

    TG_SELF_MESSAGE: (context, { text }) =>
      withDebrief(context, async () =>
        (await telegram.sendToWearer(context.uid, text))
          ? OK
          : { ok: false, detail: "Open the bot in Telegram first" },
      ),

    GMAIL_DRAFT: notYet,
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

  const afterExecute: AfterExecute = {
    FOLLOW_UP: (uid) => refresh(uid),
    // Whatever the wearer chose to write, the relay keeps the debrief, never the transcript.
    DEBRIEF: async (uid, { plan }, results) => {
      const pending = debriefs.pending(uid, plan.id);
      if (pending !== null && results.length > 0) {
        conversations.save({
          uid,
          personName: pending.brief?.person.name ?? UNKNOWN_PERSON,
          company: pending.brief?.person.company ?? "",
          goal: pending.goal,
          atIso: pending.startedAt.toISOString(),
          minutes: pending.minutes,
          debrief: pending.debrief,
          notionUrl: savedPages.get(plan.id)?.url ?? null,
        });
      }
      savedPages.delete(plan.id);
      debriefs.drop(uid, plan.id);
      await refresh(uid);
    },
  };

  return {
    async execute(uid, planId, itemIds) {
      const claimed = plans.claimForExecution(uid, planId);
      if (claimed === "not_found") {
        return { type: "error", code: "not_found", message: `No plan "${planId}"` };
      }
      if (claimed === "already_executed") {
        return { type: "error", code: "bad_message", message: "Already sent" };
      }

      const { plan, contactId } = claimed;
      const context: ExecutionContext = { uid, planId, contactId };
      const selected = new Set(itemIds);
      const results: ExecutedResults = [];
      for (const item of plan.items) {
        if (!selected.has(item.id)) continue;
        const outcome = await attempt(context, item.action);
        results.push({ itemId: item.id, ...outcome });
      }

      await afterExecute[plan.kind](uid, claimed, results);
      return { type: "executed", planId, results };
    },
  };
}
