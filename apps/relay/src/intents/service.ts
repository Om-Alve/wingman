import type { ErrorCode, Intent, ServerMessage } from "@backchannel/shared";
import type { BriefIntent } from "../briefs/service";
import type { LlmPort } from "../ports/llm";
import type { ContactStore } from "../stores/contacts";
import type { PlanStore } from "../stores/plans";

export type IntentServiceDeps = {
  llm: LlmPort;
  contacts: ContactStore;
  plans: Pick<PlanStore, "discard">;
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

const KNOWN_PEOPLE_LIMIT = 50;

export function createIntentService(deps: IntentServiceDeps): IntentService {
  const { llm, contacts, plans } = deps;

  const handlers: IntentHandlers = {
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
      plans.discard(uid, planId);
    },
  };
}
