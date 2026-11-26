import type {
  ActionPlan,
  ContactDossier,
  ContactSource,
  PlannedAction,
  ServerMessage,
  WarmIntroRequest,
} from "@backchannel/shared";
import { LINKEDIN_PROFILE } from "../briefs/service";
import type { DebriefService, PendingDebrief } from "../debrief/service";
import type { CalendarPort } from "../ports/calendar";
import type { CrmPort } from "../ports/crm";
import type { ProfilePort } from "../ports/research";
import type { TelegramPort } from "../ports/telegram";
import type { ContactStore } from "../stores/contacts";
import type { ConversationStore } from "../stores/conversations";
import type { IntroStore } from "../stores/intros";
import type { ClaimedPlan, PlanStore } from "../stores/plans";
import { monthDay, zonedIso } from "../time-zone";

export type ExecutionContext = {
  uid: string;
  planId: string;
  introId: string | null;
  contactId: string | null;
};

export type Outcome = { ok: true } | { ok: false; detail: string };

export type PlanExecutionDeps = {
  plans: PlanStore;
  intros: IntroStore;
  contacts: ContactStore;
  telegram: TelegramPort;
  crm: CrmPort;
  calendar: CalendarPort;
  debriefs: Pick<DebriefService, "pending" | "drop">;
  profile: Pick<ProfilePort, "invalidatePlaybook">;
  conversations: Pick<ConversationStore, "save">;
  now: () => Date;
  timeZone: string;
  notify(uid: string, message: ServerMessage): void;
  refreshRadar(uid: string): Promise<void>;
};

export type PlanExecution = {
  execute(uid: string, planId: string, itemIds: string[]): Promise<ServerMessage>;
  attempt(context: ExecutionContext, action: PlannedAction): Promise<Outcome>;
  announceIntro(uid: string, introId: string): Promise<void>;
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
  const { plans, intros, contacts, telegram, crm, calendar, now, timeZone, notify, refreshRadar } =
    deps;
  const { debriefs, profile, conversations } = deps;
  // The Notion page each debrief plan saved, until the plan finishes.
  const savedPages = new Map<string, string | null>();

  // A debrief's writes need the transcript and the brief, which only the pending debrief holds.
  async function withDebrief(
    { uid, planId }: ExecutionContext,
    write: (pending: PendingDebrief) => Promise<Outcome>,
  ): Promise<Outcome> {
    const pending = debriefs.pending(uid, planId);
    return pending === null ? EXPIRED : write(pending);
  }

  function requireIntro(introId: string | null): WarmIntroRequest {
    const intro = introId === null ? null : intros.get(introId);
    if (intro === null) throw new Error("This plan has no intro");
    return intro;
  }

  function requireContact(uid: string, contactId: string | null): ContactDossier {
    const person = contactId === null ? null : contacts.getById(uid, contactId);
    if (person === null) throw new Error("This plan has no contact");
    return person;
  }

  const executors: Executors = {
    TG_OPT_IN: async ({ introId }, { to, text }) => {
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

    NOTION_LOG_INTRO: async ({ introId }) => {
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
        const { url } = await crm.saveConversation({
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
        savedPages.set(context.planId, url);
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

  async function announceIntro(uid: string, introId: string): Promise<void> {
    const summary = intros.summary(introId);
    if (summary !== null) notify(uid, { type: "intro_update", intro: summary });
    await refresh(uid);
  }

  const afterExecute: AfterExecute = {
    WARM_INTRO: async (uid, { introId }) => {
      if (introId !== null && intros.get(introId)?.status === "PENDING_OPT_IN") {
        await announceIntro(uid, introId);
      }
    },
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
          notionUrl: savedPages.get(plan.id) ?? null,
        });
      }
      savedPages.delete(plan.id);
      debriefs.drop(uid, plan.id);
      await refresh(uid);
    },
  };

  return {
    attempt,
    announceIntro,

    async execute(uid, planId, itemIds) {
      const claimed = plans.claimForExecution(uid, planId);
      if (claimed === "not_found") {
        return { type: "error", code: "not_found", message: `No plan "${planId}"` };
      }
      if (claimed === "already_executed") {
        return { type: "error", code: "bad_message", message: "Already sent" };
      }

      const { plan, introId, contactId } = claimed;
      const context: ExecutionContext = { uid, planId, introId, contactId };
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
