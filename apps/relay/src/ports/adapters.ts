import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "../config";
import { type CalendarPort, createFakeCalendar } from "./calendar";
import { type CrmPort, createFakeCrm, type FakeCrm } from "./crm";
import { createNotionCrm } from "./crm-notion";
import type { DeciderPort } from "./decider";
import { createMicrosoftDecider } from "./decider-microsoft";
import { createKeptAliveFetch } from "./fetch";
import { createDecisionGrounding, type GroundingPort } from "./grounding";
import { createRuleBasedLlm, type LlmPort } from "./llm";
import { createClaudeLlm } from "./llm-claude";
import {
  createOpenAiCompatBrief,
  createOpenAiCompatCuePort,
  type OpenAiCompatDialect,
} from "./llm-openai";
import { createNotionCleanup, type NotionCleanup } from "./notion-cleanup";
import { createNotionProfile } from "./profile-notion";
import {
  createFakeProfile,
  createFakeResearch,
  createFakeSocial,
  createResearchScript,
  type ProfilePort,
  type ResearchPort,
  type ResearchScriptControl,
  type SocialPort,
} from "./research";
import { createExaHandleFinder, createExaResearch } from "./research-exa";
import { createXSocial } from "./social-x";
import { createScriptedStt, type ScriptedStt, type SttPort } from "./stt";
import { createDeepgramStt } from "./stt-deepgram";
import { createDeepgramFluxStt, isFluxModel } from "./stt-deepgram-flux";
import { createSonioxStt } from "./stt-soniox";
import type { VoiceprintPort } from "./voiceprint";
import { createSherpaVoiceprint } from "./voiceprint-sherpa";

export type AdapterMode = "fake" | "live";

export type Ports = {
  calendar: CalendarPort;
  llm: LlmPort;
  crm: CrmPort;
  stt: SttPort;
  profile: ProfilePort;
  research: ResearchPort;
  social: SocialPort;
};

export type AdapterModes = { [Port in keyof Ports]: AdapterMode } & { cue: AdapterMode };

// The lessons the rule-based debrief adds, so the playbook loop runs on fakes.
export type DebriefScript = { lessons: string[] };

export type Fakes = {
  crm: FakeCrm | null;
  stt: ScriptedStt | null;
  research: ResearchScriptControl | null;
  debrief: DebriefScript | null;
};

export type Adapters = {
  ports: Ports;
  modes: AdapterModes;
  fakes: Fakes;
  cueModel: string;
  briefModel: string;
  notionCleanup: NotionCleanup | null;
  // Without a decision model the cue model decides who spoke, as before the decider existed.
  decider: DeciderPort | null;
  // Without a decision model the prepared answers go out unchecked.
  grounding: GroundingPort | null;
  // Without a voiceprint model no voice is told from another.
  voiceprint: VoiceprintPort | null;
};

export type AdapterConfig = Pick<
  Config,
  "deepgram" | "anthropic" | "openAiCompat" | "exa" | "notion" | "x" | "demoMeeting" | "briefWriter"
> &
  // Absent, as in a test that builds services by hand, is the same as null.
  Partial<
    Pick<Config, "decision" | "groq" | "cueProvider" | "soniox" | "sttProvider" | "voiceprintModel">
  >;

type SttAdapter = { mode: "fake"; port: ScriptedStt } | { mode: "live"; port: SttPort };

type LlmAdapter = { mode: AdapterMode; port: LlmPort; briefModel: string };

type PortAdapter<Port> = { mode: AdapterMode; port: Port };

function deepgramStt({ apiKey, model, liveModel }: NonNullable<Config["deepgram"]>): SttPort {
  const command = createDeepgramStt({ apiKey, model });
  if (liveModel === undefined) return command;
  if (isFluxModel(liveModel)) return createDeepgramFluxStt({ apiKey, model: liveModel }, command);
  return { open: command.open, openLive: createDeepgramStt({ apiKey, model: liveModel }).openLive };
}

function selectStt(config: AdapterConfig): SttAdapter {
  if (config.sttProvider === "soniox" && config.soniox) {
    return { mode: "live", port: createSonioxStt(config.soniox) };
  }
  return config.deepgram === null
    ? { mode: "fake", port: createScriptedStt() }
    : { mode: "live", port: deepgramStt(config.deepgram) };
}

function selectLlm(config: AdapterConfig, script: DebriefScript): LlmAdapter {
  const rules = createRuleBasedLlm();
  if (config.anthropic === null) {
    return {
      mode: "fake",
      briefModel: "rules",
      port: {
        ...rules,
        debrief: async (input) => ({
          ...(await rules.debrief(input)),
          lessons: [...script.lessons],
        }),
      },
    };
  }
  const { apiKey, model, briefModel, baseUrl } = config.anthropic;
  // The adapter's own timeout bounds each call, and the rules answer when a call fails.
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
    ...(baseUrl === null ? {} : { baseURL: baseUrl }),
  });
  return {
    mode: "live",
    briefModel,
    port: createClaudeLlm({ client, model, briefModel, fallback: rules }),
  };
}

// One model on an OpenAI-compatible host, with everything a request to it needs.
export type CompatModel = {
  dialect: OpenAiCompatDialect;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: string;
};

function groqModel(config: AdapterConfig): CompatModel | null {
  return config.groq === undefined || config.groq === null
    ? null
    : { dialect: "groq", ...config.groq };
}

function briefCompatModel(config: AdapterConfig): CompatModel | null {
  const { briefWriter, openAiCompat } = config;
  if (briefWriter.provider === "groq") return groqModel(config);
  if (briefWriter.provider === "claude" || openAiCompat === null) return null;
  const { baseUrl, apiKey } = openAiCompat;
  return { dialect: "azure", baseUrl, apiKey, ...briefWriter };
}

// An experiment: an OpenAI-compatible endpoint writes briefs, with the rules behind it.
function selectBriefWriter(config: AdapterConfig, llm: LlmAdapter): LlmAdapter {
  const compat = briefCompatModel(config);
  if (compat === null) return llm;
  return {
    mode: llm.mode,
    briefModel: `${compat.model} (reasoning ${compat.reasoningEffort || "unset"})`,
    port: {
      ...llm.port,
      writeBrief: createOpenAiCompatBrief({
        ...compat,
        fetchImpl: fetch,
        fallback: createRuleBasedLlm(),
      }),
    },
  };
}

// The OpenAI-compatible model that writes cues, or null when Claude or the rules do.
export function cueCompatModel(config: AdapterConfig): CompatModel | null {
  const provider = config.cueProvider ?? (config.openAiCompat === null ? "claude" : "openai");
  if (provider === "groq") return groqModel(config);
  if (provider === "claude" || config.openAiCompat === null) return null;
  const { baseUrl, apiKey, cueModel, reasoningEffort } = config.openAiCompat;
  return { dialect: "azure", baseUrl, apiKey, model: cueModel, reasoningEffort };
}

// Cues need the fastest model, so they may come from a different endpoint than the rest of
// the LLM work.
function selectCue(config: AdapterConfig, llm: LlmPort): PortAdapter<LlmPort> & { model: string } {
  const compat = cueCompatModel(config);
  if (compat !== null) {
    return {
      mode: "live",
      model: compat.model,
      port: {
        ...llm,
        ...createOpenAiCompatCuePort({ ...compat, fetchImpl: createKeptAliveFetch() }),
      },
    };
  }
  if (config.anthropic !== null) return { mode: "live", model: config.anthropic.model, port: llm };
  return { mode: "fake", model: "rules", port: llm };
}

// The decider saves cue model calls. With the rules writing cues there is none to save, and
// offline runs, which blank the model keys, stay offline whatever the developer .env holds.
function selectDecider(config: AdapterConfig, cue: AdapterMode): DeciderPort | null {
  if (config.decision === undefined || config.decision === null || cue === "fake") return null;
  const { baseUrl, apiKey, model } = config.decision;
  return createMicrosoftDecider({ baseUrl, apiKey, model, fetchImpl: createKeptAliveFetch() });
}

// Offline runs, with the rules writing the answers, have nothing to check.
function selectGrounding(config: AdapterConfig, llm: AdapterMode): GroundingPort | null {
  if (config.decision === undefined || config.decision === null || llm === "fake") return null;
  const { baseUrl, apiKey, model } = config.decision;
  return createDecisionGrounding({ baseUrl, apiKey, model, fetchImpl: createKeptAliveFetch() });
}

function selectResearch(
  config: AdapterConfig,
  script: ResearchScriptControl,
  now: () => Date,
): PortAdapter<ResearchPort> {
  return config.exa === null
    ? { mode: "fake", port: createFakeResearch(script) }
    : {
        mode: "live",
        port: createExaResearch({ apiKey: config.exa.apiKey, fetchImpl: fetch, now }),
      };
}

type CrmAdapter =
  | { mode: "fake"; port: FakeCrm }
  | { mode: "live"; port: CrmPort; cleanup: NotionCleanup | null };

function selectCrm(config: AdapterConfig): CrmAdapter {
  const notion = config.notion;
  if (
    notion === null ||
    notion.conversationsDataSourceId === null ||
    notion.peopleDataSourceId === null ||
    notion.playbookPageId === null
  ) {
    return { mode: "fake", port: createFakeCrm() };
  }
  const options = {
    token: notion.token,
    fetchImpl: fetch,
    conversationsDataSourceId: notion.conversationsDataSourceId,
    peopleDataSourceId: notion.peopleDataSourceId,
    playbookPageId: notion.playbookPageId,
  };
  const { testPrefix } = notion;
  return {
    mode: "live",
    port: createNotionCrm({ ...options, testPrefix: testPrefix ?? "" }),
    cleanup: testPrefix === null ? null : createNotionCleanup({ ...options, testPrefix }),
  };
}

function selectProfile(
  config: AdapterConfig,
  script: ResearchScriptControl,
  crm: CrmAdapter,
  now: () => Date,
): PortAdapter<ProfilePort> {
  if (config.notion === null) {
    const added = crm.mode === "fake" ? () => crm.port.lessons : () => [];
    return { mode: "fake", port: createFakeProfile(script, added) };
  }
  const { token, profilePageId, playbookPageId, wearerName } = config.notion;
  return {
    mode: "live",
    port: createNotionProfile({
      token,
      profilePageId,
      playbookPageId,
      wearerName,
      fetchImpl: fetch,
      now,
    }),
  };
}

const NO_SOCIAL: SocialPort = { recentPosts: async () => [] };

// The fake X posts are fixtures, so they never sit next to real research in one brief.
function selectSocial(
  config: AdapterConfig,
  script: ResearchScriptControl,
): PortAdapter<SocialPort> {
  if (config.x === null) {
    return { mode: "fake", port: config.exa === null ? createFakeSocial(script) : NO_SOCIAL };
  }
  const findHandle =
    config.exa === null
      ? async () => null
      : createExaHandleFinder({ apiKey: config.exa.apiKey, fetchImpl: fetch });
  return {
    mode: "live",
    port: createXSocial({ bearerToken: config.x.bearerToken, fetchImpl: fetch, findHandle }),
  };
}

export function createAdapters(config: AdapterConfig, now: () => Date): Adapters {
  const stt = selectStt(config);
  const debriefScript: DebriefScript = { lessons: [] };
  const llm = selectBriefWriter(config, selectLlm(config, debriefScript));
  const cue = selectCue(config, llm.port);
  const crm = selectCrm(config);
  const calendar = createFakeCalendar({ demoMeeting: config.demoMeeting });
  const researchScript = createResearchScript();
  const research = selectResearch(config, researchScript, now);
  const profile = selectProfile(config, researchScript, crm, now);
  const social = selectSocial(config, researchScript);
  return {
    ports: {
      calendar,
      llm: cue.port,
      crm: crm.port,
      stt: stt.port,
      profile: profile.port,
      research: research.port,
      social: social.port,
    },
    modes: {
      calendar: "fake",
      llm: llm.mode,
      crm: crm.mode,
      stt: stt.mode,
      profile: profile.mode,
      research: research.mode,
      social: social.mode,
      cue: cue.mode,
    },
    fakes: {
      crm: crm.mode === "fake" ? crm.port : null,
      stt: stt.mode === "fake" ? stt.port : null,
      research: researchScript,
      debrief: llm.mode === "fake" ? debriefScript : null,
    },
    cueModel: cue.model,
    briefModel: llm.briefModel,
    notionCleanup: crm.mode === "live" ? crm.cleanup : null,
    decider: selectDecider(config, cue.mode),
    grounding: selectGrounding(config, llm.mode),
    voiceprint:
      config.voiceprintModel === undefined || config.voiceprintModel === null
        ? null
        : createSherpaVoiceprint({ modelPath: config.voiceprintModel }),
  };
}
