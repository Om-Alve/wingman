import type { ActionPlan, ErrorCode, Intent, ServerMessage } from "@backchannel/shared";
import { firstName, type LlmPort } from "../ports/llm";
import type { ContactStore } from "../stores/contacts";
import type { IntroStore } from "../stores/intros";
import type { PlanStore } from "../stores/plans";

export type IntentServiceDeps = {
  llm: LlmPort;
  contacts: ContactStore;
  intros: IntroStore;
  plans: PlanStore;
  newId: () => string;
};

export type IntentService = {
  handleUtterance(uid: string, transcript: string): Promise<ServerMessage>;
  discard(uid: string, planId: string): void;
};

type IntentOfKind = { [I in Intent as I["kind"]]: I };

type IntentHandlers = {
  [K in keyof IntentOfKind]: (uid: string, intent: IntentOfKind[K]) => Promise<ServerMessage>;
};

const error = (code: ErrorCode, message: string): ServerMessage => ({
  type: "error",
  code,
  message,
});

const noMatch = (query: string): ServerMessage => error("not_found", `No match for "${query}"`);

const KNOWN_PEOPLE_LIMIT = 50;

export function createIntentService(deps: IntentServiceDeps): IntentService {
  const { llm, contacts, intros, plans, newId } = deps;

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

    FOLLOW_UP: async () => error("bad_message", "Follow-ups are not available yet"),

    UNKNOWN: async () => error("bad_message", "Did not catch that"),
  };

  function dispatch<K extends Intent["kind"]>(
    uid: string,
    kind: K,
    intent: IntentOfKind[K],
  ): Promise<ServerMessage> {
    return handlers[kind](uid, intent);
  }

  return {
    async handleUtterance(uid, transcript) {
      const knownPeople = contacts
        .listAll(uid)
        .slice(0, KNOWN_PEOPLE_LIMIT)
        .map(({ name, company }) => ({ name, company }));
      const intent = await llm.routeIntent({ transcript, knownPeople });
      return dispatch(uid, intent.kind, intent);
    },

    discard(uid, planId) {
      const discarded = plans.discard(uid, planId);
      if (discarded !== null && discarded.introId !== null) intros.discardDraft(discarded.introId);
    },
  };
}
