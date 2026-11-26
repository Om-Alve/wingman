import type {
  ActionPlan,
  Brief,
  Debrief,
  ErrorCode,
  Outcome,
  PlanItem,
  ServerMessage,
  Speaker,
} from "@backchannel/shared";
import type { Conversation } from "../live/conversation";
import type { LiveService } from "../live/service";
import type { LlmPort } from "../ports/llm";
import type { ProfilePort, WearerProfile } from "../ports/research";
import type { TelegramPort } from "../ports/telegram";
import type { PlanStore } from "../stores/plans";
import { firstWord, tidy } from "../text";
import { monthDay } from "../time-zone";
import type { DebriefDraft } from "./draft";

export type DebriefServiceDeps = {
  live: Pick<LiveService, "takeEnded">;
  llm: Pick<LlmPort, "debrief">;
  profile: Pick<ProfilePort, "wearerProfile" | "playbook">;
  plans: Pick<PlanStore, "save">;
  telegram: Pick<TelegramPort, "canReachWearer">;
  newId(): string;
  now(): Date;
  timeZone: string;
};

// Everything the debrief's writes need. The transcript lives only here, in memory.
export type PendingDebrief = {
  uid: string;
  plan: ActionPlan;
  debrief: Debrief;
  brief: Brief | null;
  goal: string;
  turns: Array<{ speaker: Speaker; text: string }>;
  minutes: number;
  startedAt: Date;
};

export type DebriefService = {
  run(
    uid: string,
    conversationId: string,
    emit: (message: ServerMessage) => void,
    signal: AbortSignal,
  ): Promise<void>;
  // The newest debrief that never reached the wearer, at most once.
  unsent(uid: string): ServerMessage | null;
  pending(uid: string, planId: string): PendingDebrief | null;
  drop(uid: string, planId: string): void;
};

// The lens gives up on a debrief after 45 seconds.
export const DEBRIEF_REPLY_MS = 44_000;
export const PENDING_DEBRIEF_MS = 30 * 60_000;
export const RECAP_MESSAGE_MAX_CHARS = 600;
// Bounded so that these reads and the model's own 40-second timeout fit inside the reply deadline.
const CONTEXT_WAIT_MS = 3_000;
const MIN_FINAL_TURNS = 2;
const MIN_TRANSCRIPT_CHARS = 150;
const TITLE_MAX_CHARS = 120;

const OUTCOME_LABELS: Record<Outcome, string> = {
  achieved: "Achieved",
  progress: "Progress",
  missed: "Missed",
  unclear: "Unclear",
};

type Timer = ReturnType<typeof setTimeout>;

type Entry = PendingDebrief & { sent: boolean; timer: Timer };

type Drafted =
  | { kind: "drafted"; draft: DebriefDraft }
  | { kind: "failed"; cause: unknown }
  | { kind: "late" };

const error = (code: ErrorCode, message: string): ServerMessage => ({
  type: "error",
  code,
  message,
});

export function tooShortToDebrief(turns: readonly { text: string }[]): boolean {
  const chars = turns.reduce((total, turn) => total + turn.text.trim().length, 0);
  return turns.length < MIN_FINAL_TURNS || chars < MIN_TRANSCRIPT_CHARS;
}

function cutLines(lines: readonly string[], maxChars: number): string {
  let text = "";
  for (const line of lines) {
    const next = text === "" ? line : `${text}\n${line}`;
    if (next.length > maxChars) break;
    text = next;
  }
  return text;
}

export function recapMessage(debrief: Debrief, person: string | null): string {
  const promised = debrief.commitments.map(
    ({ owner, text }) => `- ${owner === "me" ? "Me" : "Them"}: ${text}`,
  );
  return cutLines(
    [
      person === null ? "Debrief" : `Debrief: ${person}`,
      `Outcome: ${OUTCOME_LABELS[debrief.outcome]}`,
      debrief.recap,
      ...(debrief.nextStep === "" ? [] : [`Next step: ${debrief.nextStep}`]),
      ...(promised.length === 0 ? [] : ["Promised:", ...promised]),
    ],
    RECAP_MESSAGE_MAX_CHARS,
  );
}

export type DebriefPlanInput = {
  planId: string;
  debrief: Debrief;
  brief: Brief | null;
  goal: string;
  endedAt: Date;
  timeZone: string;
  reachesWearer: boolean;
};

export function conversationTitle({ brief, goal, endedAt, timeZone }: DebriefPlanInput): string {
  if (brief === null) return `Conversation on ${monthDay(endedAt, timeZone)}`;
  const { name } = brief.person;
  return tidy(goal === "" ? name : `${name} - ${goal}`, TITLE_MAX_CHARS);
}

export function debriefPlan(input: DebriefPlanInput): ActionPlan {
  const { planId, debrief, brief, reachesWearer } = input;
  const person = brief?.person.name ?? null;
  const items: PlanItem[] = [
    {
      id: "save_conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: conversationTitle(input) },
    },
    ...(person === null
      ? []
      : [
          {
            id: "update_person",
            enabled: true,
            action: { kind: "NOTION_UPDATE_PERSON", name: person },
          } satisfies PlanItem,
        ]),
    ...(debrief.lessons.length === 0
      ? []
      : [
          {
            id: "add_lessons",
            enabled: true,
            action: { kind: "NOTION_ADD_LESSONS", lessons: debrief.lessons },
          } satisfies PlanItem,
        ]),
    ...(reachesWearer
      ? [
          {
            id: "tg_recap",
            enabled: true,
            action: { kind: "TG_SELF_MESSAGE", text: recapMessage(debrief, person) },
          } satisfies PlanItem,
        ]
      : []),
  ];
  return {
    id: planId,
    kind: "DEBRIEF",
    title: `Debrief: ${person === null ? "conversation" : firstWord(person)}`,
    items,
  };
}

function within<T>(work: () => Promise<T>, ms: number, missing: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(missing), ms);
    work().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(missing);
      },
    );
  });
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.constructor.name : typeof cause;
}

export function createDebriefService(deps: DebriefServiceDeps): DebriefService {
  const { live, llm, profile, plans, telegram, newId, now, timeZone } = deps;
  const entries = new Map<string, Entry>();

  async function draftFor(uid: string, conversation: Conversation, minutes: number) {
    const [wearer, playbook] = await Promise.all([
      conversation.wearer === null
        ? within<WearerProfile | null>(() => profile.wearerProfile(uid), CONTEXT_WAIT_MS, null)
        : Promise.resolve(conversation.wearer),
      within(() => profile.playbook(uid), CONTEXT_WAIT_MS, []),
    ]);
    return llm.debrief({
      goal: conversation.brief?.goal ?? "",
      wearer,
      brief: conversation.brief,
      playbook,
      turns: conversation.turns.map(({ speaker, text }) => ({ speaker, text })),
      cues: conversation.cues.map(({ cue }) => cue),
      minutes,
    });
  }

  function drafted(uid: string, conversation: Conversation, minutes: number): Promise<Drafted> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ kind: "late" }), DEBRIEF_REPLY_MS);
      draftFor(uid, conversation, minutes).then(
        (draft) => {
          clearTimeout(timer);
          resolve({ kind: "drafted", draft });
        },
        (cause: unknown) => {
          clearTimeout(timer);
          resolve({ kind: "failed", cause });
        },
      );
    });
  }

  async function keep(
    uid: string,
    conversation: Conversation,
    draft: DebriefDraft,
    minutes: number,
  ): Promise<Entry> {
    const debrief: Debrief = { conversationId: conversation.id, ...draft };
    const goal = conversation.brief?.goal ?? "";
    const plan = debriefPlan({
      planId: newId(),
      debrief,
      brief: conversation.brief,
      goal,
      endedAt: now(),
      timeZone,
      reachesWearer: await telegram.canReachWearer(uid).catch(() => false),
    });
    plans.save({ uid, introId: null, plan });
    const entry: Entry = {
      uid,
      plan,
      debrief,
      brief: conversation.brief,
      goal,
      turns: conversation.turns.map(({ speaker, text }) => ({ speaker, text })),
      minutes,
      startedAt: new Date(conversation.startedAtMs),
      sent: false,
      timer: setTimeout(() => entries.delete(plan.id), PENDING_DEBRIEF_MS),
    };
    entries.set(plan.id, entry);
    return entry;
  }

  const messageOf = (entry: Entry): ServerMessage => ({
    type: "debrief",
    debrief: entry.debrief,
    plan: entry.plan,
  });

  return {
    async run(uid, conversationId, emit, signal) {
      const send = (message: ServerMessage): boolean => {
        if (signal.aborted) return false;
        emit(message);
        return true;
      };
      const conversation = live.takeEnded(uid, conversationId);
      if (conversation === null) {
        send(error("not_found", "No conversation to debrief"));
        return;
      }
      if (tooShortToDebrief(conversation.turns)) {
        send(error("bad_message", "Too short to debrief"));
        return;
      }
      const debriefStartMs = now().getTime();
      const minutes = Math.max(1, Math.round((debriefStartMs - conversation.startedAtMs) / 60_000));
      const result = await drafted(uid, conversation, minutes);
      const elapsed = now().getTime() - debriefStartMs;
      if (result.kind !== "drafted") {
        console.error(
          result.kind === "late"
            ? `[relay] debrief gave up after ${elapsed} ms`
            : `[relay] debrief failed: ${describe(result.cause)}`,
        );
        send(error("upstream_failed", "Debrief failed"));
        return;
      }
      const entry = await keep(uid, conversation, result.draft, minutes);
      console.log(
        `[relay] debrief (${entry.debrief.outcome}, ${entry.plan.items.length} writes) in ${elapsed} ms`,
      );
      entry.sent = send(messageOf(entry));
    },

    unsent(uid) {
      const waiting = [...entries.values()].filter((entry) => entry.uid === uid && !entry.sent);
      const newest = waiting.at(-1);
      if (newest === undefined) return null;
      newest.sent = true;
      return messageOf(newest);
    },

    pending(uid, planId) {
      const entry = entries.get(planId);
      if (entry === undefined || entry.uid !== uid) return null;
      const { sent: _sent, timer: _timer, ...pending } = entry;
      return pending;
    },

    drop(uid, planId) {
      const entry = entries.get(planId);
      if (entry === undefined || entry.uid !== uid) return;
      clearTimeout(entry.timer);
      entries.delete(planId);
    },
  };
}
