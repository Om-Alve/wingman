import type { Api } from "./api";
import type { Clock } from "./clock";
import { relativeTime } from "./format";
import { INTRO_STATUS_LABELS } from "./labels";
import { fromResult, useLoadable } from "./loadable";

type Props = { api: Api; clock: Clock };

export function IntrosTab({ api, clock }: Props) {
  const intros = useLoadable(async () => fromResult(await api.listIntros(), (body) => body.intros));
  const { state } = intros;

  return (
    <section class="card">
      <div class="section-head">
        <h2 class="section-title">Intros</h2>
        <button type="button" class="button plain" onClick={intros.reload}>
          Refresh
        </button>
      </div>
      {state.kind === "loading" && <p class="hint">Loading</p>}
      {state.kind === "error" && <p class="error">{state.message}</p>}
      {state.kind === "ready" && state.data.length === 0 && (
        <p class="hint">No intros yet. Say "Intro Elena to Alex" on your glasses.</p>
      )}
      {state.kind === "ready" && state.data.length > 0 && (
        <ul class="rows" aria-label="Intros">
          {state.data.map((intro) => (
            <li class="row intro" key={intro.id}>
              <div class="intro-text">
                <span class="contact-name">
                  {intro.personAName} &lt;-&gt; {intro.personBName}
                </span>
                <span class="hint">{intro.context}</span>
              </div>
              <div class="intro-meta">
                <span class={`status status-${intro.status.toLowerCase()}`}>
                  {INTRO_STATUS_LABELS[intro.status]}
                </span>
                <span class="hint">{relativeTime(intro.updatedAt, clock())}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
