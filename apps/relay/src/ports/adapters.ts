import { type CalendarPort, createFakeCalendar } from "./calendar";

export type AdapterMode = "fake" | "live";

export type Ports = { calendar: CalendarPort };

export type AdapterModes = { [Port in keyof Ports]: AdapterMode };

export function createAdapters(): { ports: Ports; modes: AdapterModes } {
  return {
    ports: { calendar: createFakeCalendar() },
    modes: { calendar: "fake" },
  };
}
