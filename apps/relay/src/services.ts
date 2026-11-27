import { type BriefService, createBriefService } from "./briefs/service";
import type { Config } from "./config";
import type { Database } from "./db/database";
import { createDebriefService, type DebriefService } from "./debrief/service";
import { createIntentService, type IntentService } from "./intents/service";
import { createLiveService, type LiveService } from "./live/service";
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
import type { NotionCleanup } from "./ports/notion-cleanup";
import type { ProfilePort } from "./ports/research";
import type { SttPort } from "./ports/stt";
import type { TelegramPort } from "./ports/telegram";
import type { TelegramBotControl } from "./ports/telegram-grammy";
import { createBriefStore } from "./stores/briefs";
import { type ContactStore, createContactStore } from "./stores/contacts";
import { type ConversationStore, createConversationStore } from "./stores/conversations";
import type { StoreDeps } from "./stores/deps";
import { createPlanStore, type PlanStore } from "./stores/plans";
import { createTelegramChatStore, type TelegramChatStore } from "./stores/telegram-chats";

export type Services = {
  db: Database;
  now: () => Date;
  newId: () => string;
  contacts: ContactStore;
  plans: PlanStore;
  conversations: ConversationStore;
  telegramChats: TelegramChatStore;
  intents: IntentService;
  briefs: BriefService;
  live: LiveService;
  debriefs: DebriefService;
  pairing: Pairing;
  calendar: CalendarPort;
  llm: LlmPort;
  telegram: TelegramPort;
  crm: CrmPort;
  profile: ProfilePort;
  stt: SttPort;
  adapterModes: AdapterModes;
  fakes: Fakes;
  telegramBot: TelegramBotControl | null;
  cueModel: string;
  briefModel: string;
  timeZone: string;
  notionUrls: NotionUrls;
  notionCleanup: NotionCleanup | null;
};

export type NotionUrls = { profile: string | null; playbook: string | null };

const notionPageUrl = (id: string | null) =>
  id === null ? null : `https://www.notion.so/${id.replaceAll("-", "")}`;

export type ServiceDeps = StoreDeps & PairingDeps;

export type ServiceConfig = AdapterConfig &
  Pick<Config, "timeZone" | "deckUrl" | "researchTimeoutMs" | "live">;

export function createServices(db: Database, deps: ServiceDeps, config: ServiceConfig): Services {
  const telegramChats = createTelegramChatStore(db, deps);
  const adapters = createAdapters(config, { telegramChats }, deps.now);
  const contacts = createContactStore(db, deps);
  const plans = createPlanStore(db, deps);
  const { llm, profile, research, social } = adapters.ports;
  const briefs = createBriefService({
    profile,
    research,
    social,
    llm,
    grounding: adapters.grounding,
    contacts,
    briefs: createBriefStore(db),
    now: deps.now,
    newId: deps.newId,
    timeouts: { sourceMs: config.researchTimeoutMs },
  });
  const pairing = createPairing(db, deps);
  const live = createLiveService({
    stt: adapters.ports.stt,
    llm,
    profile,
    briefs,
    contacts,
    wearerName: (uid) => pairing.userName(uid),
    newId: deps.newId,
    nowMs: () => deps.now().getTime(),
    config: config.live,
    ...(adapters.decider === null ? {} : { decider: adapters.decider }),
  });
  return {
    db,
    now: deps.now,
    newId: deps.newId,
    contacts,
    plans,
    conversations: createConversationStore(db),
    telegramChats,
    intents: createIntentService({
      llm,
      contacts,
      plans,
      calendar: adapters.ports.calendar,
      newId: deps.newId,
      now: deps.now,
      timeZone: config.timeZone,
      deckUrl: config.deckUrl,
    }),
    briefs,
    live,
    debriefs: createDebriefService({
      live,
      llm,
      profile,
      plans,
      telegram: adapters.ports.telegram,
      newId: deps.newId,
      now: deps.now,
      timeZone: config.timeZone,
    }),
    pairing,
    calendar: adapters.ports.calendar,
    llm,
    telegram: adapters.ports.telegram,
    crm: adapters.ports.crm,
    profile,
    stt: adapters.ports.stt,
    adapterModes: adapters.modes,
    fakes: adapters.fakes,
    telegramBot: adapters.telegramBot,
    cueModel: adapters.cueModel,
    briefModel: adapters.briefModel,
    timeZone: config.timeZone,
    notionUrls: {
      profile: notionPageUrl(config.notion?.profilePageId ?? null),
      playbook: notionPageUrl(config.notion?.playbookPageId ?? null),
    },
    notionCleanup: adapters.notionCleanup,
  };
}
