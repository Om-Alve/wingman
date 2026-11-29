import type { ServerMessage } from "@wingman/shared";
import type { PlanExecution } from "../plans/execution";
import { buildRadar } from "../radar";
import type { Services } from "../services";
import { createBriefStore } from "../stores/briefs";
import { meteredBriefs, meteredIntents } from "../usage/metered";
import { Session, type SessionDeps, type SessionIO } from "./session";

export function sessionDeps(
  services: Services,
  execution: Pick<PlanExecution, "execute">,
): SessionDeps {
  const briefStore = createBriefStore(services.db);
  const { voiceprints } = services;
  return {
    authenticate: (deviceToken) => services.pairing.authenticate(deviceToken),
    contacts: services.contacts,
    // What a wearer asks for over their socket counts against their day's allowance.
    intents: meteredIntents(services.intents, services.meter),
    execution,
    stt: services.stt,
    briefs: meteredBriefs(services.briefs, services.meter),
    live: services.live,
    liveAllowed: (uid) => services.meter.remaining(uid, "live_seconds") > 0,
    debriefs: services.debriefs,
    radar: (uid) => buildRadar({ ...services, briefStore }, uid, services.now()),
    // A briefing is said while the wearer holds the glasses, so its voice is theirs.
    ...(voiceprints === null ? {} : { onBriefingAudio: voiceprints.enroll }),
  };
}

export class Hub {
  private readonly sessions = new Set<Session>();

  constructor(private readonly deps: SessionDeps) {}

  connect(io: SessionIO): Session {
    const session = new Session(this.deps, io);
    this.sessions.add(session);
    return session;
  }

  disconnect(session: Session): void {
    session.dispose();
    this.sessions.delete(session);
  }

  push(uid: string, message: ServerMessage): number {
    let delivered = 0;
    for (const session of this.sessions) {
      if (session.readyUid === uid && session.deliver(message)) delivered++;
    }
    return delivered;
  }

  async refreshRadar(uid: string): Promise<number> {
    const radar = await this.deps.radar(uid);
    return this.push(uid, { type: "snapshot", radar });
  }
}
