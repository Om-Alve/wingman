import type { Hono } from "hono";
import type { Services } from "../services";

export function registerFollowUpDevRoutes(app: Hono, services: Services): void {
  const { adapterModes, fakes } = services;

  const fakeCalendar = adapterModes.calendar === "fake" ? fakes.calendar : null;
  if (fakeCalendar !== null) {
    app.get("/dev/calendar/events", (c) => c.json({ ok: true, events: fakeCalendar.events }));
  }

  const fakeCrm = adapterModes.crm === "fake" ? fakes.crm : null;
  if (fakeCrm !== null) {
    app.get("/dev/crm/people", (c) => c.json({ ok: true, people: fakeCrm.people }));
  }
}
