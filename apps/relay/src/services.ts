import type { Database } from "./db/database";
import { createIntentService, type IntentService } from "./intents/service";
import { createPairing, type Pairing, type PairingDeps } from "./pairing/pairing";
import {
  type AdapterConfig,
  type AdapterModes,
  createAdapters,
  type Fakes,
} from "./ports/adapters";
import type { CalendarPort } from "./ports/calendar";
import type { CrmPort } from "./ports/crm";
import type { LlmPort } from "./ports/llm";
import type { SttPort } from "./ports/stt";
import type { TelegramPort } from "./ports/telegram";
import type { TelegramBotControl } from "./ports/telegram-grammy";
import { type ContactStore, createContactStore } from "./stores/contacts";
import type { StoreDeps } from "./stores/deps";
import { createIntroStore, type IntroStore } from "./stores/intros";
import { createPlanStore, type PlanStore } from "./stores/plans";
import { createTelegramChatStore, type TelegramChatStore } from "./stores/telegram-chats";

export type Services = {
  db: Database;
  now: () => Date;
  newId: () => string;
  contacts: ContactStore;
  intros: IntroStore;
  plans: PlanStore;
  telegramChats: TelegramChatStore;
  intents: IntentService;
  pairing: Pairing;
  calendar: CalendarPort;
  llm: LlmPort;
  telegram: TelegramPort;
  crm: CrmPort;
  stt: SttPort;
  adapterModes: AdapterModes;
  fakes: Fakes;
  telegramBot: TelegramBotControl | null;
};

export type ServiceDeps = StoreDeps & PairingDeps;

export function createServices(db: Database, deps: ServiceDeps, config: AdapterConfig): Services {
  const telegramChats = createTelegramChatStore(db, deps);
  const adapters = createAdapters(config, { telegramChats });
  const contacts = createContactStore(db, deps);
  const intros = createIntroStore(db, deps);
  const plans = createPlanStore(db, deps);
  return {
    db,
    now: deps.now,
    newId: deps.newId,
    contacts,
    intros,
    plans,
    telegramChats,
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
    stt: adapters.ports.stt,
    adapterModes: adapters.modes,
    fakes: adapters.fakes,
    telegramBot: adapters.telegramBot,
  };
}
