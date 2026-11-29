import {
  BRIEF_LIMITS,
  type Brief,
  type Coverage,
  type Intent,
  type ResearchStatus,
  type ResearchStep,
  type ServerMessage,
} from "@backchannel/shared";
import { lessonText } from "../playbook";
import type { GroundingPort } from "../ports/grounding";
import type { LlmPort } from "../ports/llm";
import type {
  Finding,
  PersonFinding,
  ProfilePort,
  ResearchPort,
  SocialPort,
  SourceStep,
  WearerProfile,
} from "../ports/research";
import type { BriefStore } from "../stores/briefs";
import type { ContactStore } from "../stores/contacts";
import { type BriefInput, keepIfAsked, newestFirst } from "./draft";

export type BriefIntent = Extract<Intent, { kind: "BRIEF" }>;

export type BriefServiceDeps = {
  profile: ProfilePort;
  research: ResearchPort;
  social: SocialPort;
  llm: LlmPort;
  // Null without a decision model, and then the answers go out unchecked.
  grounding: GroundingPort | null;
  contacts: ContactStore;
  briefs: BriefStore;
  now: () => Date;
  newId: () => string;
  timeouts: { sourceMs: number };
};

export type BriefService = {
  run(
    uid: string,
    intent: BriefIntent,
    emit: (message: ServerMessage) => void,
    signal: AbortSignal,
  ): Promise<void>;
  get(uid: string, briefId: string): Brief | null;
};

export type CoverageCounts = { person: boolean; postsAndSocial: number; web: number };

// A profile alone says who they are, not what they care about now.
export function coverageOf({ person, postsAndSocial, web }: CoverageCounts): Coverage {
  if (person && postsAndSocial >= 2 && web >= 1) return "rich";
  if (postsAndSocial + web === 0) return "thin";
  if (!person && postsAndSocial + web < 2) return "thin";
  return "partial";
}

export function sourcesOf(person: PersonFinding | null, findings: readonly Finding[]) {
  const ordered = [...(person === null ? [] : [person.finding]), ...newestFirst(findings)];
  const seen = new Set<string>();
  const sources: Brief["sources"] = [];
  for (const { title, url } of ordered) {
    if (seen.has(url)) continue;
    seen.add(url);
    sources.push({ title, url });
  }
  return sources.slice(0, BRIEF_LIMITS.sources);
}

// Every writer may copy a playbook line with or without the date and name the debrief put in
// front, so the brief keeps the lesson alone.
export function briefLessons(lessons: readonly string[]): string[] {
  return [...new Set(lessons.map(lessonText).filter((lesson) => lesson !== ""))];
}

type Gathered = {
  profile: WearerProfile | null;
  playbook: string[];
  people: PersonFinding | null;
  posts: Finding[];
  web: Finding[];
  x: Finding[];
};

type StepSpec<K extends SourceStep> = {
  started: string;
  run(): Promise<Gathered[K]>;
  done(value: Gathered[K]): string;
  missing: Gathered[K];
};

type Settled<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "failed" | "timed_out" | "aborted" };

// Prepared answers are written beside the brief and sent again with it when they arrive, which
// took up to 11 s on Nov 27. Past this they are given up.
export const IF_ASKED_TIMEOUT_MS = 20_000;

const POSTS_WINDOW_DAYS = 90;
export const LINKEDIN_PROFILE = /^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\//i;
const DAY_MS = 24 * 60 * 60_000;

function counted(count: number, one: string, many: string, none: string): string {
  if (count === 0) return none;
  return `${count} ${count === 1 ? one : many}`;
}

function settle<T>(work: () => Promise<T>, timeoutMs: number, signal: AbortSignal) {
  return new Promise<Settled<T>>((resolve) => {
    const finish = (settled: Settled<T>) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(settled);
    };
    const onAbort = () => finish({ ok: false, reason: "aborted" });
    const timer = setTimeout(() => finish({ ok: false, reason: "timed_out" }), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(work)
      .then(
        (value) => finish({ ok: true, value }),
        (cause: unknown) => {
          console.warn(
            `[relay] research source failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
          );
          finish({ ok: false, reason: "failed" });
        },
      );
  });
}

function within<T, L>(work: Promise<T>, timeoutMs: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<L>((resolve) => {
    timer = setTimeout(() => resolve(late), timeoutMs);
  });
  return Promise.race([work, timedOut]).finally(() => clearTimeout(timer));
}

export function createBriefService(deps: BriefServiceDeps): BriefService {
  const { profile, research, social, llm, grounding, contacts, briefs, now, newId, timeouts } =
    deps;

  return {
    async run(uid, intent, emit, signal) {
      const { person: name, company, goal } = intent;
      const progress = (step: ResearchStep, status: ResearchStatus, detail: string) => {
        if (!signal.aborted) emit({ type: "research_progress", step, status, detail });
      };

      async function gather<K extends SourceStep>(step: K, spec: StepSpec<K>) {
        progress(step, "started", spec.started);
        const settled = await settle(spec.run, timeouts.sourceMs, signal);
        if (settled.ok) {
          progress(step, "done", spec.done(settled.value));
          return settled.value;
        }
        if (settled.reason !== "aborted") {
          progress(step, "failed", settled.reason === "timed_out" ? "Timed out" : "Unavailable");
        }
        return spec.missing;
      }

      if (signal.aborted) return;
      const query = { name, company };
      const sinceIso = new Date(now().getTime() - POSTS_WINDOW_DAYS * DAY_MS).toISOString();
      const [wearer, playbook, people, posts, web, x] = await Promise.all([
        gather("profile", {
          started: "Reading your profile",
          run: () => profile.wearerProfile(uid),
          done: (found) => (found === null ? "No profile found" : "Profile loaded"),
          missing: null,
        }),
        gather("playbook", {
          started: "Reading your playbook",
          run: () => profile.playbook(uid),
          done: (lessons) => counted(lessons.length, "lesson", "lessons", "No lessons yet"),
          missing: [],
        }),
        gather("people", {
          started: "Finding their profile",
          run: () => research.person(query),
          done: (found) => {
            if (found === null) return "No profile found";
            return LINKEDIN_PROFILE.test(found.finding.url)
              ? "LinkedIn profile found"
              : "Profile found";
          },
          missing: null,
        }),
        gather("posts", {
          started: "Reading their posts",
          run: () => research.posts({ ...query, sinceIso }),
          done: (found) => counted(found.length, "recent post", "recent posts", "No posts found"),
          missing: [],
        }),
        gather("web", {
          started: "Searching the web",
          run: () => research.web({ ...query, goal }),
          done: (found) => counted(found.length, "page", "pages", "No pages found"),
          missing: [],
        }),
        gather("x", {
          started: "Checking X",
          run: () => social.recentPosts(query),
          done: (found) => counted(found.length, "post on X", "posts on X", "No posts on X"),
          missing: [],
        }),
      ]);
      if (signal.aborted) return;

      progress("writing", "started", "Writing your brief");
      const [record = null] = contacts.search(uid, name);
      const input: BriefInput = {
        person: name,
        company,
        goal,
        today: now().toISOString().slice(0, 10),
        profile: wearer,
        playbook,
        record,
        personFinding: people,
        posts,
        web,
        social: x,
      };
      grounding?.warm();
      const answers = within(llm.prepareAnswers(input), IF_ASKED_TIMEOUT_MS, null);
      const draft = await llm.writeBrief(input);
      if (signal.aborted) return;
      progress("writing", "done", "Brief ready");

      const brief: Brief = {
        id: newId(),
        person: draft.person,
        goal,
        hooks: draft.hooks,
        beliefs: draft.beliefs,
        history: draft.history,
        angle: draft.angle,
        opener: draft.opener,
        ask: draft.ask,
        avoid: draft.avoid,
        lessons: briefLessons(draft.lessons),
        sources: sourcesOf(people, [...posts, ...x, ...web]),
        coverage: coverageOf({
          person: people !== null,
          postsAndSocial: posts.length + x.length,
          web: web.length,
        }),
        createdAt: now().toISOString(),
        ifAsked: [],
      };
      briefs.save(uid, brief);
      emit({ type: "brief", brief });

      // A brief that a newer one replaced, or whose session closed, still gets its answers in
      // the store, where opening it again or starting a conversation from it reads them.
      const written = await answers;
      if (written === null) {
        console.warn(`[relay] prepared answers gave up after ${IF_ASKED_TIMEOUT_MS} ms`);
        return;
      }
      const kept = keepIfAsked(written, draft);
      const ifAsked =
        grounding === null || kept.length === 0
          ? kept
          : await grounding.supported(wearer, goal, kept);
      if (ifAsked.length === 0) return;
      const answered: Brief = { ...brief, ifAsked };
      briefs.save(uid, answered);
      if (!signal.aborted) emit({ type: "brief", brief: answered });
    },

    get(uid, briefId) {
      return briefs.get(uid, briefId);
    },
  };
}
