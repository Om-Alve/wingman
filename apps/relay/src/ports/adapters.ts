import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { type CalendarPort, createFakeCalendar } from "./calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "./crm";
import { createRuleBasedLlm, type LlmPort } from "./llm";
import { createFakeTelegram, type FakeTelegram, type TelegramPort } from "./telegram";

export type AdapterMode = "fake" | "live";

export type Ports = { calendar: CalendarPort; llm: LlmPort; telegram: TelegramPort; crm: CrmPort };

export type AdapterModes = { [Port in keyof Ports]: AdapterMode };

export type Fakes = { telegram: FakeTelegram | null; crm: FakeCrm | null };

export type Adapters = { ports: Ports; modes: AdapterModes; fakes: Fakes };

const FIXTURE_HANDLES = FIXTURE_CONTACTS.flatMap((contact) =>
  contact.telegramHandle === undefined ? [] : [contact.telegramHandle],
);

export function createAdapters(): Adapters {
  const telegram = createFakeTelegram({ reachable: FIXTURE_HANDLES });
  const crm = createFakeCrm();
  return {
    ports: { calendar: createFakeCalendar(), llm: createRuleBasedLlm(), telegram, crm },
    modes: { calendar: "fake", llm: "fake", telegram: "fake", crm: "fake" },
    fakes: { telegram, crm },
  };
}
