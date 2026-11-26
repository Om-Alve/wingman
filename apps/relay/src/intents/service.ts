import type {
  ActionPlan,
  ContactDossier,
  ErrorCode,
  Intent,
  PlanItem,
  ServerMessage,
} from "@backchannel/shared";
import { parseTelegramHandle } from "@backchannel/shared";
import type { BriefIntent } from "../briefs/service";
import type { CalendarPort } from "../ports/calendar";
import { type FollowUpMeeting, firstName, type LlmPort } from "../ports/llm";
import type { ContactStore } from "../stores/contacts";
import type { PlanStore } from "../stores/plans";

export type IntentServiceDeps = {
  llm: LlmPort;
  contacts: ContactStore;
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

// A lone @handle is what the badge scan sends.
function loneHandle(transcript: string): string | null {
  const text = transcript.trim();
  return text.startsWith("@") ? parseTelegramHandle(text) : null;
}

export function handleBrief(contact: ContactDossier | null, transcript: string): BriefIntent {
  return contact === null
    ? { kind: "BRIEF", person: transcript.trim(), company: "", goal: "" }
    : { kind: "BRIEF", person: contact.name, company: contact.company, goal: "" };
}

export function createIntentService(deps: IntentServiceDeps): IntentService {
  const { llm, contacts, plans, calendar, newId, now, timeZone, deckUrl } = deps;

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
      plans.save({ uid, contactId: person.id, plan });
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
      const handle = loneHandle(transcript);
      if (handle !== null) {
        session.startBrief(handleBrief(contacts.findByHandle(uid, handle), transcript));
        return null;
      }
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
