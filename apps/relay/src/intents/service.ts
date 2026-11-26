import type {
  ActionPlan,
  ContactDossier,
  ErrorCode,
  Intent,
  PlanItem,
  ServerMessage,
} from "@backchannel/shared";
import type { BriefIntent } from "../briefs/service";
import type { CalendarPort } from "../ports/calendar";
import { type FollowUpMeeting, firstName, type LlmPort } from "../ports/llm";
import type { ContactStore } from "../stores/contacts";
import type { IntroStore } from "../stores/intros";
import type { PlanStore } from "../stores/plans";

export type IntentServiceDeps = {
  llm: LlmPort;
  contacts: ContactStore;
  intros: IntroStore;
  plans: PlanStore;
  calendar: CalendarPort;
  newId: () => string;
  now: () => Date;
  timeZone: string;
  deckUrl: string | null;
};

export type UtteranceSession = { startBrief(intent: BriefIntent): void };

export type IntentService = {
  handleUtterance(
    uid: string,
    transcript: string,
    session: UtteranceSession,
  ): Promise<ServerMessage | null>;
  discard(uid: string, planId: string): void;
};

type IntentOfKind = { [I in Intent as I["kind"]]: I };

type IntentHandlers = {
  [K in keyof IntentOfKind]: (
    uid: string,
    intent: IntentOfKind[K],
    session: UtteranceSession,
  ) => Promise<ServerMessage | null>;
};

const error = (code: ErrorCode, message: string): ServerMessage => ({
  type: "error",
  code,
  message,
});

const noMatch = (query: string): ServerMessage => error("not_found", `No match for "${query}"`);

const KNOWN_PEOPLE_LIMIT = 50;

function messageItems({ telegramHandle }: ContactDossier, text: string): PlanItem[] {
  if (telegramHandle === undefined) return [];
  return [
    { id: "tg_message", enabled: true, action: { kind: "TG_MESSAGE", to: telegramHandle, text } },
  ];
}

export function createIntentService(deps: IntentServiceDeps): IntentService {
  const { llm, contacts, intros, plans, calendar, newId, now, timeZone, deckUrl } = deps;

  // A busy slot is still offered, switched off, so the wearer can see why and turn it back on.
  async function holdItems(uid: string, meeting: FollowUpMeeting | null): Promise<PlanItem[]> {
    if (meeting === null) return [];
    const { title, startIso, endIso } = meeting;
    const free = await calendar.isFree(uid, startIso, endIso);
    return [
      {
        id: "gcal_hold",
        enabled: free,
        action: { kind: "GCAL_HOLD", title, startIso, endIso, free },
      },
    ];
  }

  const handlers: IntentHandlers = {
    LOOKUP: async (uid, { query }) => {
      const [dossier] = contacts.search(uid, query);
      return dossier === undefined ? noMatch(query) : { type: "dossier", dossier };
    },

    WARM_INTRO: async (uid, { personA: nameA, personB: nameB, context }) => {
      const [personA] = contacts.search(uid, nameA);
      if (personA === undefined) return noMatch(nameA);
      const [personB] = contacts.search(uid, nameB);
      if (personB === undefined) return noMatch(nameB);
      if (personA.id === personB.id) return error("bad_message", "Pick two different people");
      if (personB.telegramHandle === undefined) {
        return error("bad_message", `${firstName(personB)} has no Telegram handle`);
      }

      const optIn = await llm.draftOptIn({ personA, personB, context });
      const intro = intros.createDraft({ requesterUid: uid, personA, personB, context });
      const plan: ActionPlan = {
        id: newId(),
        kind: "WARM_INTRO",
        title: `Intro ${firstName(personA)} -> ${firstName(personB)}`,
        items: [
          {
            id: "tg_opt_in",
            enabled: true,
            action: { kind: "TG_OPT_IN", to: personB.telegramHandle, text: optIn },
          },
          {
            id: "notion_log",
            enabled: true,
            action: {
              kind: "NOTION_LOG_INTRO",
              summary: `${firstName(personA)} <-> ${firstName(personB)} (Pending)`,
            },
          },
        ],
      };
      plans.save({ uid, introId: intro.id, plan });
      return { type: "plan", plan };
    },

    FOLLOW_UP: async (uid, { person: name, asks }) => {
      const [person] = contacts.search(uid, name);
      if (person === undefined) return noMatch(name);

      const draft = await llm.planFollowUp({ person, asks, now: now(), timeZone, deckUrl });
      const plan: ActionPlan = {
        id: newId(),
        kind: "FOLLOW_UP",
        title: `Follow up with ${firstName(person)}`,
        items: [
          ...messageItems(person, draft.message),
          {
            id: "notion_save",
            enabled: true,
            action: { kind: "NOTION_SAVE_CONTACT", name: person.name, note: draft.note },
          },
          ...(await holdItems(uid, draft.meeting)),
        ],
      };
      plans.save({ uid, introId: null, contactId: person.id, plan });
      return { type: "plan", plan };
    },

    BRIEF: async (_uid, intent, session) => {
      session.startBrief(intent);
      return null;
    },

    UNKNOWN: async () => error("bad_message", "Did not catch that"),
  };

  function dispatch<K extends Intent["kind"]>(
    uid: string,
    kind: K,
    intent: IntentOfKind[K],
    session: UtteranceSession,
  ): Promise<ServerMessage | null> {
    return handlers[kind](uid, intent, session);
  }

  return {
    async handleUtterance(uid, transcript, session) {
      const knownPeople = contacts
        .listAll(uid)
        .slice(0, KNOWN_PEOPLE_LIMIT)
        .map(({ name, company }) => ({ name, company }));
      const intent = await llm.routeIntent({ transcript, knownPeople });
      return dispatch(uid, intent.kind, intent, session);
    },

    discard(uid, planId) {
      const discarded = plans.discard(uid, planId);
      if (discarded !== null && discarded.introId !== null) intros.discardDraft(discarded.introId);
    },
  };
}
