import type { ConversationDetail, ConversationSummary } from "@backchannel/shared";
import { useState } from "preact/hooks";
import type { Api } from "./api";
import type { Clock } from "./clock";
import { minutesText, relativeTime } from "./format";
import { OUTCOME_LABELS } from "./labels";
import { fromResult, fromServedResult, useLoadable } from "./loadable";
import type { TelegramPort } from "./telegram";
import { ExternalLink, NotServedNote } from "./ui";

type Props = { api: Api; telegram: TelegramPort; clock: Clock };

type View = { kind: "list" } | { kind: "detail"; id: string };

const OWNER_LABELS = { me: "Me", them: "Them" } as const;

function personLine(summary: ConversationSummary): string {
  return [summary.personName, summary.company].filter(Boolean).join(", ");
}

function OutcomeLabel({ summary }: { summary: ConversationSummary }) {
  return (
    <span class={`outcome outcome-${summary.outcome}`}>{OUTCOME_LABELS[summary.outcome]}</span>
  );
}

function ConversationRow({
  summary,
  nowMs,
  onOpen,
}: {
  summary: ConversationSummary;
  nowMs: number;
  onOpen(): void;
}) {
  return (
    <li class="row-item">
      <button type="button" class="row row-button" onClick={onOpen}>
        <span class="row-text">
          <span class="contact-name">{personLine(summary)}</span>
          {summary.goal && <span class="hint">{summary.goal}</span>}
        </span>
        <span class="row-meta">
          <OutcomeLabel summary={summary} />
          <span class="hint">{relativeTime(summary.atIso, nowMs)}</span>
        </span>
      </button>
    </li>
  );
}

function ListSection({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <section class="detail-section">
      <h3 class="section-title">{title}</h3>
      <ul class="bullets">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function DebriefView({
  conversation,
  telegram,
  nowMs,
}: {
  conversation: ConversationDetail;
  telegram: TelegramPort;
  nowMs: number;
}) {
  const { summary, debrief, minutes, notionUrl } = conversation;
  const promised = (["me", "them"] as const).flatMap((owner) =>
    debrief.commitments
      .filter((commitment) => commitment.owner === owner)
      .map((commitment) => `${OWNER_LABELS[owner]}: ${commitment.text}`),
  );
  return (
    <>
      <h2 class="detail-title">{personLine(summary)}</h2>
      {summary.goal && <p class="hint detail-goal">{summary.goal}</p>}
      <p class="detail-meta">
        <OutcomeLabel summary={summary} />
        <span class="hint">{minutesText(minutes)}</span>
        <span class="hint">{relativeTime(summary.atIso, nowMs)}</span>
      </p>
      <section class="detail-section">
        <h3 class="section-title">Recap</h3>
        <p class="detail-text">{debrief.recap}</p>
      </section>
      <ListSection title="Went well" items={debrief.wentWell} />
      <ListSection title="Do differently" items={debrief.improve} />
      <ListSection title="Promised" items={promised} />
      {debrief.nextStep && (
        <section class="detail-section">
          <h3 class="section-title">Next step</h3>
          <p class="detail-text">{debrief.nextStep}</p>
        </section>
      )}
      <ListSection title="Added to playbook" items={debrief.lessons} />
      {notionUrl !== null && (
        <ExternalLink url={notionUrl} label="Open in Notion" telegram={telegram} />
      )}
    </>
  );
}

function ConversationView({
  api,
  telegram,
  clock,
  id,
  onBack,
}: Props & { id: string; onBack(): void }) {
  const detail = useLoadable(async () =>
    fromResult(await api.getConversation(id), (body) => body.conversation),
  );
  const { state } = detail;
  return (
    <section class="card">
      <button type="button" class="button plain back" onClick={onBack}>
        Back
      </button>
      {state.kind === "loading" && <p class="hint">Loading</p>}
      {state.kind === "error" && <p class="error">{state.message}</p>}
      {state.kind === "ready" && (
        <DebriefView conversation={state.data} telegram={telegram} nowMs={clock()} />
      )}
    </section>
  );
}

export function TalksTab({ api, telegram, clock }: Props) {
  const [view, setView] = useState<View>({ kind: "list" });
  const conversations = useLoadable(async () =>
    fromServedResult(await api.listConversations(), (body) => body.conversations),
  );
  const { state } = conversations;

  if (view.kind === "detail") {
    return (
      <ConversationView
        key={view.id}
        api={api}
        telegram={telegram}
        clock={clock}
        id={view.id}
        onBack={() => setView({ kind: "list" })}
      />
    );
  }

  const list = state.kind === "ready" && state.data.kind === "served" ? state.data.data : [];
  return (
    <section class="card">
      <div class="section-head">
        <h2 class="section-title">Conversations</h2>
        <button type="button" class="button plain" onClick={conversations.reload}>
          Refresh
        </button>
      </div>
      {state.kind === "loading" && <p class="hint">Loading</p>}
      {state.kind === "error" && <p class="error">{state.message}</p>}
      {state.kind === "ready" && list.length === 0 && (
        <p class="hint">
          No conversations yet. On your glasses, say who you are about to talk to and what you want.
        </p>
      )}
      {list.length > 0 && (
        <ul class="rows" aria-label="Conversations">
          {list.map((summary) => (
            <ConversationRow
              key={summary.conversationId}
              summary={summary}
              nowMs={clock()}
              onOpen={() => setView({ kind: "detail", id: summary.conversationId })}
            />
          ))}
        </ul>
      )}
      {state.kind === "ready" && state.data.kind === "not_served" && <NotServedNote />}
    </section>
  );
}
