import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { Bot } from "grammy";
import type { Config } from "../config";
import type { TelegramChatStore } from "../stores/telegram-chats";
import { type CalendarPort, createFakeCalendar } from "./calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "./crm";
import { createRuleBasedLlm, type LlmPort } from "./llm";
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
};

export type AdapterModes = { [Port in keyof Ports]: AdapterMode };

export type Fakes = { telegram: FakeTelegram | null; crm: FakeCrm | null; stt: ScriptedStt | null };

export type Adapters = {
  ports: Ports;
  modes: AdapterModes;
  fakes: Fakes;
  telegramBot: TelegramBotControl | null;
};

export type AdapterConfig = Pick<Config, "telegram" | "deepgram">;

export type AdapterStores = { telegramChats: TelegramChatStore };

type TelegramAdapter =
  | { mode: "fake"; port: FakeTelegram }
  | { mode: "live"; port: GrammyTelegram };

type SttAdapter = { mode: "fake"; port: ScriptedStt } | { mode: "live"; port: SttPort };

const FIXTURE_HANDLES = FIXTURE_CONTACTS.flatMap((contact) =>
  contact.telegramHandle === undefined ? [] : [contact.telegramHandle],
);

function selectTelegram(config: AdapterConfig, stores: AdapterStores): TelegramAdapter {
  if (config.telegram === null) {
    return { mode: "fake", port: createFakeTelegram({ reachable: FIXTURE_HANDLES }) };
  }
  const { botToken, botUsername } = config.telegram;
  return {
    mode: "live",
    port: createGrammyTelegram({
      bot: new Bot(botToken),
      botUsername,
      chats: stores.telegramChats,
    }),
  };
}

function selectStt(config: AdapterConfig): SttAdapter {
  return config.deepgram === null
    ? { mode: "fake", port: createScriptedStt() }
    : { mode: "live", port: createDeepgramStt(config.deepgram) };
}

export function createAdapters(config: AdapterConfig, stores: AdapterStores): Adapters {
  const telegram = selectTelegram(config, stores);
  const stt = selectStt(config);
  const crm = createFakeCrm();
  return {
    ports: {
      calendar: createFakeCalendar(),
      llm: createRuleBasedLlm(),
      telegram: telegram.port,
      crm,
      stt: stt.port,
    },
    modes: { calendar: "fake", llm: "fake", telegram: telegram.mode, crm: "fake", stt: stt.mode },
    fakes: {
      telegram: telegram.mode === "fake" ? telegram.port : null,
      crm,
      stt: stt.mode === "fake" ? stt.port : null,
    },
    telegramBot: telegram.mode === "live" ? telegram.port : null,
  };
}
