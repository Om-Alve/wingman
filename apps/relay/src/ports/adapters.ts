import Anthropic from "@anthropic-ai/sdk";
import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { Bot } from "grammy";
import { type Config, miniappUrl } from "../config";
import type { TelegramChatStore } from "../stores/telegram-chats";
import { type CalendarPort, createFakeCalendar, type FakeCalendar } from "./calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "./crm";
import { createRuleBasedLlm, type LlmPort } from "./llm";
import { createClaudeLlm } from "./llm-claude";
import { createOpenAiCompatCue } from "./llm-openai";
import { createNotionProfile } from "./profile-notion";
import {
  createFakeProfile,
  createFakeResearch,
  createFakeSocial,
  createResearchScript,
  type ProfilePort,
  type ResearchPort,
  type ResearchScriptControl,
  type SocialPort,
} from "./research";
import { createExaHandleFinder, createExaResearch } from "./research-exa";
import { createXSocial } from "./social-x";
import { createScriptedStt, type ScriptedStt, type SttPort } from "./stt";
import { createDeepgramStt } from "./stt-deepgram";
import { createFakeTelegram, type FakeTelegram, type TelegramPort } from "./telegram";
import {
  createGrammyTelegram,
  type GrammyTelegram,
  type TelegramBotControl,
} from "./telegram-grammy";

export type AdapterMode = "fake" | "live";

export type Ports = {
  calendar: CalendarPort;
  llm: LlmPort;
  telegram: TelegramPort;
  crm: CrmPort;
  stt: SttPort;
  profile: ProfilePort;
  research: ResearchPort;
  social: SocialPort;
};

export type AdapterModes = { [Port in keyof Ports]: AdapterMode } & { cue: AdapterMode };

export type Fakes = {
  telegram: FakeTelegram | null;
  crm: FakeCrm | null;
  stt: ScriptedStt | null;
  calendar: FakeCalendar | null;
  research: ResearchScriptControl | null;
};

export type Adapters = {
  ports: Ports;
  modes: AdapterModes;
  fakes: Fakes;
  telegramBot: TelegramBotControl | null;
  cueModel: string;
};

export type AdapterConfig = Pick<
  Config,
  "telegram" | "deepgram" | "anthropic" | "openAiCompat" | "exa" | "notion" | "x" | "publicUrl"
>;

export type AdapterStores = { telegramChats: TelegramChatStore };

type TelegramAdapter =
  | { mode: "fake"; port: FakeTelegram }
  | { mode: "live"; port: GrammyTelegram };

type SttAdapter = { mode: "fake"; port: ScriptedStt } | { mode: "live"; port: SttPort };

type LlmAdapter = { mode: AdapterMode; port: LlmPort };

type PortAdapter<Port> = { mode: AdapterMode; port: Port };

const FIXTURE_HANDLES = FIXTURE_CONTACTS.flatMap((contact) =>
  contact.telegramHandle === undefined ? [] : [contact.telegramHandle],
);

function selectTelegram(config: AdapterConfig, stores: AdapterStores): TelegramAdapter {
  if (config.telegram === null) {
    return { mode: "fake", port: createFakeTelegram({ reachable: FIXTURE_HANDLES }) };
  }
  const { botToken, botUsername } = config.telegram;
  const { publicUrl } = config;
  return {
    mode: "live",
    port: createGrammyTelegram({
      bot: new Bot(botToken),
      botUsername,
      chats: stores.telegramChats,
      miniAppUrl: publicUrl === null ? null : miniappUrl(publicUrl),
    }),
  };
}

function selectStt(config: AdapterConfig): SttAdapter {
  return config.deepgram === null
    ? { mode: "fake", port: createScriptedStt() }
    : { mode: "live", port: createDeepgramStt(config.deepgram) };
}

function selectLlm(config: AdapterConfig): LlmAdapter {
  const rules = createRuleBasedLlm();
  if (config.anthropic === null) return { mode: "fake", port: rules };
  const { apiKey, model, briefModel, baseUrl } = config.anthropic;
  // The adapter's own timeout bounds each call, and the rules answer when a call fails.
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
    ...(baseUrl === null ? {} : { baseURL: baseUrl }),
  });
  return { mode: "live", port: createClaudeLlm({ client, model, briefModel, fallback: rules }) };
}

// Cues need the fastest model, so they may come from a different endpoint than the rest of
// the LLM work.
function selectCue(config: AdapterConfig, llm: LlmPort): LlmAdapter & { model: string } {
  if (config.openAiCompat !== null) {
    const { baseUrl, apiKey, cueModel, reasoningEffort } = config.openAiCompat;
    return {
      mode: "live",
      model: cueModel,
      port: {
        ...llm,
        cue: createOpenAiCompatCue({
          baseUrl,
          apiKey,
          model: cueModel,
          reasoningEffort,
          fetchImpl: fetch,
        }),
      },
    };
  }
  if (config.anthropic !== null) return { mode: "live", model: config.anthropic.model, port: llm };
  return { mode: "fake", model: "rules", port: llm };
}

function selectResearch(
  config: AdapterConfig,
  script: ResearchScriptControl,
  now: () => Date,
): PortAdapter<ResearchPort> {
  return config.exa === null
    ? { mode: "fake", port: createFakeResearch(script) }
    : {
        mode: "live",
        port: createExaResearch({ apiKey: config.exa.apiKey, fetchImpl: fetch, now }),
      };
}

function selectProfile(
  config: AdapterConfig,
  script: ResearchScriptControl,
  now: () => Date,
): PortAdapter<ProfilePort> {
  if (config.notion === null) return { mode: "fake", port: createFakeProfile(script) };
  const { token, profilePageId, playbookPageId, wearerName } = config.notion;
  return {
    mode: "live",
    port: createNotionProfile({
      token,
      profilePageId,
      playbookPageId,
      wearerName,
      fetchImpl: fetch,
      now,
    }),
  };
}

const NO_SOCIAL: SocialPort = { recentPosts: async () => [] };

// The fake X posts are fixtures, so they never sit next to real research in one brief.
function selectSocial(
  config: AdapterConfig,
  script: ResearchScriptControl,
): PortAdapter<SocialPort> {
  if (config.x === null) {
    return { mode: "fake", port: config.exa === null ? createFakeSocial(script) : NO_SOCIAL };
  }
  const findHandle =
    config.exa === null
      ? async () => null
      : createExaHandleFinder({ apiKey: config.exa.apiKey, fetchImpl: fetch });
  return {
    mode: "live",
    port: createXSocial({ bearerToken: config.x.bearerToken, fetchImpl: fetch, findHandle }),
  };
}

export function createAdapters(
  config: AdapterConfig,
  stores: AdapterStores,
  now: () => Date,
): Adapters {
  const telegram = selectTelegram(config, stores);
  const stt = selectStt(config);
  const llm = selectLlm(config);
  const cue = selectCue(config, llm.port);
  const crm = createFakeCrm();
  const calendar = createFakeCalendar({ now });
  const researchScript = createResearchScript();
  const research = selectResearch(config, researchScript, now);
  const profile = selectProfile(config, researchScript, now);
  const social = selectSocial(config, researchScript);
  return {
    ports: {
      calendar,
      llm: cue.port,
      telegram: telegram.port,
      crm,
      stt: stt.port,
      profile: profile.port,
      research: research.port,
      social: social.port,
    },
    modes: {
      calendar: "fake",
      llm: llm.mode,
      telegram: telegram.mode,
      crm: "fake",
      stt: stt.mode,
      profile: profile.mode,
      research: research.mode,
      social: social.mode,
      cue: cue.mode,
    },
    fakes: {
      telegram: telegram.mode === "fake" ? telegram.port : null,
      crm,
      stt: stt.mode === "fake" ? stt.port : null,
      calendar,
      research: researchScript,
    },
    telegramBot: telegram.mode === "live" ? telegram.port : null,
    cueModel: cue.model,
  };
}
