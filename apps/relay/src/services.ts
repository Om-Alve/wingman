import type { Database } from "./db/database";
import { createIntentService, type IntentService } from "./intents/service";
import { createPairing, type Pairing, type PairingDeps } from "./pairing/pairing";
import { type AdapterModes, createAdapters, type Fakes } from "./ports/adapters";
import type { CalendarPort } from "./ports/calendar";
import type { CrmPort } from "./ports/crm";
import type { LlmPort } from "./ports/llm";
import type { TelegramPort } from "./ports/telegram";
import { type ContactStore, createContactStore } from "./stores/contacts";
import type { StoreDeps } from "./stores/deps";
import { createIntroStore, type IntroStore } from "./stores/intros";
import { createPlanStore, type PlanStore } from "./stores/plans";

export type Services = {
  db: Database;
  now: () => Date;
  contacts: ContactStore;
  intros: IntroStore;
  plans: PlanStore;
  intents: IntentService;
  pairing: Pairing;
  calendar: CalendarPort;
  llm: LlmPort;
  telegram: TelegramPort;
  crm: CrmPort;
  adapterModes: AdapterModes;
  fakes: Fakes;
};

export type ServiceDeps = StoreDeps & PairingDeps;

export function createServices(db: Database, deps: ServiceDeps): Services {
  const adapters = createAdapters();
  const contacts = createContactStore(db, deps);
  const intros = createIntroStore(db, deps);
  const plans = createPlanStore(db, deps);
  return {
    db,
    now: deps.now,
    contacts,
    intros,
    plans,
    intents: createIntentService({
      llm: adapters.ports.llm,
      contacts,
      intros,
      plans,
      newId: deps.newId,
    }),
    pairing: createPairing(db, deps),
    calendar: adapters.ports.calendar,
    llm: adapters.ports.llm,
    telegram: adapters.ports.telegram,
    crm: adapters.ports.crm,
    adapterModes: adapters.modes,
    fakes: adapters.fakes,
  };
}
