import type { ServerMessage } from "@backchannel/shared";
import type { PlanExecution } from "../plans/execution";
import { buildRadar } from "../radar";
import type { Services } from "../services";
import { createBriefStore } from "../stores/briefs";
import { Session, type SessionDeps, type SessionIO } from "./session";

export function sessionDeps(
  services: Services,
  execution: Pick<PlanExecution, "execute">,
): SessionDeps {
  const briefStore = createBriefStore(services.db);
  return {
    authenticate: (deviceToken) => services.pairing.authenticate(deviceToken),
    contacts: services.contacts,
    intents: services.intents,
    execution,
    stt: services.stt,
    briefs: services.briefs,
    live: services.live,
    debriefs: services.debriefs,
    radar: (uid) => buildRadar({ ...services, briefStore }, uid, services.now()),
    onBriefingAudio: (uid, pcm) => {
      services.live.enrollVoice?.(uid, pcm);
    },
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
