import type { Database } from "./db/database";
import { createPairing, type Pairing, type PairingDeps } from "./pairing/pairing";
import { type AdapterModes, createAdapters } from "./ports/adapters";
import type { CalendarPort } from "./ports/calendar";
import { type ContactStore, createContactStore } from "./stores/contacts";
import type { StoreDeps } from "./stores/deps";
import { createIntroStore, type IntroStore } from "./stores/intros";

export type Services = {
  db: Database;
  now: () => Date;
  contacts: ContactStore;
  intros: IntroStore;
  pairing: Pairing;
  calendar: CalendarPort;
  adapterModes: AdapterModes;
};

export type ServiceDeps = StoreDeps & PairingDeps;

export function createServices(db: Database, deps: ServiceDeps): Services {
  const adapters = createAdapters();
  return {
    db,
    now: deps.now,
    contacts: createContactStore(db, deps),
    intros: createIntroStore(db, deps),
    pairing: createPairing(db, deps),
    calendar: adapters.ports.calendar,
    adapterModes: adapters.modes,
  };
}
