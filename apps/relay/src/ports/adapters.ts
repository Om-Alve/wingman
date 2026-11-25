import { type CalendarPort, createFakeCalendar } from "./calendar";
import { createRuleBasedLlm, type LlmPort } from "./llm";

export type AdapterMode = "fake" | "live";

export type Ports = { calendar: CalendarPort; llm: LlmPort };

export type AdapterModes = { [Port in keyof Ports]: AdapterMode };

export function createAdapters(): { ports: Ports; modes: AdapterModes } {
  return {
    ports: { calendar: createFakeCalendar(), llm: createRuleBasedLlm() },
    modes: { calendar: "fake", llm: "fake" },
  };
}
