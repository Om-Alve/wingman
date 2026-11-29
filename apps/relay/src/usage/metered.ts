import type { ServerMessage } from "@wingman/shared";
import type { BriefService } from "../briefs/service";
import type { IntentService } from "../intents/service";
import type { Meter } from "./meter";

export const limitReached = (what: string): Extract<ServerMessage, { type: "error" }> => ({
  type: "error",
  code: "limit_reached",
  message: `Daily ${what} limit reached`,
});

// A brief is counted when its research starts, since that is when it is paid for.
export function meteredBriefs(briefs: BriefService, meter: Meter): BriefService {
  return {
    ...briefs,
    async run(uid, intent, emit, signal) {
      if (!meter.take(uid, "briefs", 1)) {
        emit(limitReached("brief"));
        return;
      }
      await briefs.run(uid, intent, emit, signal);
    },
  };
}

export function meteredIntents(intents: IntentService, meter: Meter): IntentService {
  return {
    ...intents,
    handleUtterance: async (uid, text, session) =>
      meter.take(uid, "utterances", 1)
        ? intents.handleUtterance(uid, text, session)
        : limitReached("request"),
  };
}
