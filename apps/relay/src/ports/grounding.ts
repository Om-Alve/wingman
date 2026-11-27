import type { IfAsked } from "@backchannel/shared";
import { z } from "zod";
import { systemOneUrl } from "./decider-microsoft";
import type { Fetch } from "./fetch";
import type { WearerProfile } from "./research";

// Keeps the prepared answers whose claims about the wearer the wearer's profile states.
export interface GroundingPort {
  // Opens the connection before the answers arrive: a cold one took 2.2 s on Nov 27.
  warm(): void;
  supported(profile: WearerProfile | null, items: readonly IfAsked[]): Promise<IfAsked[]>;
}

// The decision model's answer moves with the wording, so it is data the eval can vary. Without
// its last sentence, concessions and questions back were dropped as unsupported.
export type GroundingWording = {
  instructions: string;
  criteria: { true: string; false: string } | null;
};

export const GROUNDING_WORDING: GroundingWording = {
  instructions:
    "wearer_answer is a line the wearer will say in a conversation. Is every factual claim it makes about the wearer stated in wearer_profile? A line that claims nothing about the wearer, such as a concession, an admission that they lack something, or a question back, makes no unsupported claim.",
  criteria: {
    true: "Every claim about the wearer's work, employer, projects, numbers, results, and habits is stated in wearer_profile. A skill the profile lists only under skills is claimed as a skill, not as what the wearer does in their job",
    false:
      "The answer adds something wearer_profile does not state: a number, an employer, a result, how often or how well they do something, or a listed skill turned into a duty of their current job",
  },
};

// The support the decision model must give an answer for it to be kept. Measured on Nov 27 with
// eval:brief -- --grounding src/briefs/grounding-set.json: 21 of 22 unsupported answers caught,
// 2 of 55 supported ones dropped.
export const GROUNDING_THRESHOLD = 0.6;

export const GROUNDING_TIMEOUT_MS = 3_000;

const NO_PROFILE = "(none)";

export function groundingRequestBody(
  model: string,
  profile: WearerProfile | null,
  { question, answer }: IfAsked,
  wording: GroundingWording,
) {
  return {
    model,
    state: {
      wearer_profile: profile === null ? NO_PROFILE : `${profile.name}.\n${profile.summary}`,
      question_asked: question,
      wearer_answer: answer,
    },
    questions: {
      supported: {
        type: "noul",
        instructions: wording.instructions,
        ...(wording.criteria === null ? {} : { criteria: wording.criteria }),
      },
    },
  };
}

const ResponseSchema = z.object({
  answers: z.object({
    supported: z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }),
  }),
});

// An answer whose check failed is kept: the instructions already forbid such claims, and losing
// every answer to one dropped connection would cost the wearer more.
export function keepSupported(
  items: readonly IfAsked[],
  supports: ReadonlyArray<number | null>,
  threshold: number,
): IfAsked[] {
  return items.filter((_, index) => {
    const support = supports[index] ?? null;
    return support === null || support >= threshold;
  });
}

export type DecisionGroundingOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetchImpl: Fetch;
  threshold?: number;
  timeoutMs?: number;
  wording?: GroundingWording;
};

function describeError(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

export function createDecisionGrounding(options: DecisionGroundingOptions): GroundingPort & {
  // The decision model's support for one answer, or null when the request failed.
  support(profile: WearerProfile | null, item: IfAsked): Promise<number | null>;
} {
  const { apiKey, model, fetchImpl } = options;
  const threshold = options.threshold ?? GROUNDING_THRESHOLD;
  const timeoutMs = options.timeoutMs ?? GROUNDING_TIMEOUT_MS;
  const wording = options.wording ?? GROUNDING_WORDING;
  const url = systemOneUrl(options.baseUrl);

  async function support(profile: WearerProfile | null, item: IfAsked): Promise<number | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const reading = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      body: JSON.stringify(groundingRequestBody(model, profile, item, wording)),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return `HTTP ${response.status}`;
        const parsed = ResponseSchema.safeParse(await response.json());
        return parsed.success ? parsed.data.answers.supported.noul : "response failed the schema";
      })
      .catch((error: unknown) =>
        controller.signal.aborted
          ? `timed out after ${timeoutMs} ms`
          : `request failed: ${describeError(error)}`,
      );
    clearTimeout(timer);
    if (typeof reading === "number") return reading;
    console.warn(`[relay] grounding ${model} failed: ${reading}`);
    return null;
  }

  return {
    warm() {
      void fetchImpl(options.baseUrl, { method: "GET" })
        .then((response) => response.arrayBuffer())
        .catch(() => undefined);
    },
    support,
    async supported(profile, items) {
      const supports = await Promise.all(items.map((item) => support(profile, item)));
      return keepSupported(items, supports, threshold);
    },
  };
}
