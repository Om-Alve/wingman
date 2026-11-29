import { type BriefService, createBriefService } from "./briefs/service";
import { type Config, OWNER_UID } from "./config";
import type { Database } from "./db/database";
import { createDebriefService, type DebriefService } from "./debrief/service";
import { createTracedLiveService, fileTrace, tracedStt } from "./dev/trace";
import { createIntentService, type IntentService } from "./intents/service";
import { createLiveService, type LiveDeps, type LiveService } from "./live/service";
import { createWearerVoiceprints, type WearerVoiceprints } from "./live/voiceprint";
import { createNotionAccounts, type NotionAccounts } from "./notion/accounts";
import { createConnectionStore } from "./notion/connections";
import { createSealer } from "./notion/seal";
import { createPairing, type Pairing, type PairingDeps } from "./pairing/pairing";
import {
  type AdapterConfig,
  type AdapterModes,
  createAdapters,
  type Fakes,
} from "./ports/adapters";
import type { CalendarPort } from "./ports/calendar";
import type { Fetch } from "./ports/fetch";
import type { LlmPort } from "./ports/llm";
import type { NotionCleanup } from "./ports/notion-cleanup";
import type { ProfilePort } from "./ports/research";
import type { SttPort } from "./ports/stt";
import type { TelegramPort } from "./ports/telegram";
import { createTelegramBot, webhookSecret } from "./ports/telegram-bot";
import { localRecords } from "./records/local";
import { profileOver, type Records, type RecordsFor } from "./records/records";
import { createBriefStore } from "./stores/briefs";
import { type ContactStore, createContactStore } from "./stores/contacts";
import { type ConversationStore, createConversationStore } from "./stores/conversations";
import type { StoreDeps } from "./stores/deps";
import { createLessonStore } from "./stores/lessons";
import { createPlanStore, type PlanStore } from "./stores/plans";
import { createProfileStore, type ProfileStore } from "./stores/profiles";
import { createTelegramAccounts, type TelegramAccounts } from "./telegram/accounts";
import { createChatStore } from "./telegram/chats";
import { createMeter, DEFAULT_USAGE_LIMITS, type Meter } from "./usage/meter";

export type Services = {
  db: Database;
  now: () => Date;
  newId: () => string;
  contacts: ContactStore;
  plans: PlanStore;
  conversations: ConversationStore;
  intents: IntentService;
  briefs: BriefService;
  live: LiveService;
  // Null on a relay with no voiceprint model.
  voiceprints: WearerVoiceprints | null;
  debriefs: DebriefService;
  pairing: Pairing;
  calendar: CalendarPort;
  llm: LlmPort;
  records: RecordsFor;
  // Every wearer's records behind one port, for what reads by uid.
  profile: ProfilePort;
  profiles: ProfileStore;
  // Null on a relay with no Notion sign-in set up.
  notion: NotionAccounts | null;
  // Null on a relay with no Telegram bot.
  telegramAccounts: TelegramAccounts | null;
  // The chat a wearer's debriefs go to, null when they have none.
  telegram: (uid: string) => TelegramPort | null;
  meter: Meter;
  stt: SttPort;
  adapterModes: AdapterModes;
  fakes: Fakes;
  cueModel: string;
  briefModel: string;
  timeZone: string;
  notionCleanup: NotionCleanup | null;
};

// notionFetch reaches a wearer's Notion, telegramFetch the Telegram bot API. Absent, each is the
// global fetch.
export type ServiceDeps = StoreDeps &
  PairingDeps & { notionFetch?: Fetch; telegramFetch?: typeof fetch };

// Without usage, as in a test that builds services by hand, the limits are the defaults.
// Without notionOAuth no wearer can sign in to Notion. Without traceFile nothing is traced.
// Without telegram no debrief goes to Telegram.
export type ServiceConfig = AdapterConfig &
  Pick<Config, "timeZone" | "researchTimeoutMs" | "live"> &
  Partial<Pick<Config, "usage" | "notionOAuth" | "traceFile" | "telegram">>;

export function createServices(db: Database, deps: ServiceDeps, config: ServiceConfig): Services {
  const adapters = createAdapters(config, deps.now);
  const contacts = createContactStore(db, deps);
  const plans = createPlanStore(db, deps);
  const { llm, research, social } = adapters.ports;
  const profiles = createProfileStore(db);
  const local = localRecords({ profiles, lessons: createLessonStore(db), now: deps.now });
  // The dev wearer's records are the ones .env names, or the fakes, as before there were accounts.
  const dev: Records = {
    profile: adapters.ports.profile,
    lessons: adapters.ports.crm,
    pages: adapters.ports.crm,
  };
  const { notionOAuth = null, traceFile = null, telegram: telegramConfig = null } = config;
  const notion =
    notionOAuth === null
      ? null
      : createNotionAccounts({
          oauth: notionOAuth,
          store: createConnectionStore(db, {
            sealer: createSealer(notionOAuth.secretsKey),
            now: deps.now,
            randomToken: deps.randomToken,
          }),
          profiles,
          fetchImpl: deps.notionFetch ?? fetch,
          now: deps.now,
        });
  const records: RecordsFor = (uid) =>
    uid === OWNER_UID ? dev : (notion?.records(uid) ?? local(uid));
  const profile = profileOver(records);
  const telegramAccounts =
    telegramConfig === null
      ? null
      : createTelegramAccounts({
          bot: createTelegramBot(telegramConfig.botToken, deps.telegramFetch ?? fetch),
          store: createChatStore(db, deps),
          ownerChatId: telegramConfig.ownerChatId,
          webhookSecret: webhookSecret(telegramConfig.botToken),
        });
  const telegram = (uid: string): TelegramPort | null => telegramAccounts?.port(uid) ?? null;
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
  const meter = createMeter(db, config.usage ?? DEFAULT_USAGE_LIMITS, deps.now);
  const trace = traceFile === null ? null : fileTrace(traceFile, deps.now);
  const stt = trace === null ? adapters.ports.stt : tracedStt(adapters.ports.stt, trace);
  const voiceprints =
    adapters.voiceprint === null ? null : createWearerVoiceprints(adapters.voiceprint);
  const liveDeps: LiveDeps = {
    stt,
    llm,
    profile,
    briefs,
    contacts,
    wearerName: (uid) => pairing.userName(uid),
    newId: deps.newId,
    nowMs: () => deps.now().getTime(),
    config: config.live,
    usage: {
      allowanceMs: (uid) => meter.remaining(uid, "live_seconds") * 1000,
      ended: (uid, ms) => meter.add(uid, "live_seconds", Math.round(ms / 1000)),
    },
    ...(adapters.decider === null ? {} : { decider: adapters.decider }),
    ...(voiceprints === null ? {} : { voiceprints }),
  };
  const live =
    trace === null ? createLiveService(liveDeps) : createTracedLiveService(liveDeps, trace);
  return {
    db,
    now: deps.now,
    newId: deps.newId,
    contacts,
    plans,
    conversations: createConversationStore(db),
    intents: createIntentService({ llm, contacts, plans }),
    briefs,
    live,
    voiceprints,
    debriefs: createDebriefService({
      live,
      llm,
      profile,
      keepsPeople: (uid) => records(uid).pages !== null,
      sendsTelegram: (uid) => telegram(uid) !== null,
      plans,
      newId: deps.newId,
      now: deps.now,
      timeZone: config.timeZone,
    }),
    pairing,
    calendar: adapters.ports.calendar,
    llm,
    records,
    profile,
    profiles,
    notion,
    telegramAccounts,
    telegram,
    meter,
    stt,
    adapterModes: adapters.modes,
    fakes: adapters.fakes,
    cueModel: adapters.cueModel,
    briefModel: adapters.briefModel,
    timeZone: config.timeZone,
    notionCleanup: adapters.notionCleanup,
  };
}
