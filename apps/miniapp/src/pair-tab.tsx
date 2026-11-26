import type { MeResponse, PairingCodeResponse } from "@backchannel/shared";
import type { Api } from "./api";
import { type Clock, useNow } from "./clock";
import { countdownText, groupCode, secondsUntil } from "./format";
import { statusRows } from "./labels";
import { fromResult, type Loadable, useLoadable } from "./loadable";

type Props = { api: Api; clock: Clock };

function CodeView({ state, clock }: { state: Loadable<PairingCodeResponse>; clock: Clock }) {
  const now = useNow(clock);
  if (state.kind === "loading") return <p class="hint code-placeholder">Getting a code</p>;
  if (state.kind === "error") return <p class="error">{state.message}</p>;
  const secondsLeft = secondsUntil(state.data.expiresAtIso, now);
  const expired = secondsLeft <= 0;
  return (
    <>
      <p class={expired ? "code expired" : "code"}>{groupCode(state.data.code)}</p>
      <p class="hint" aria-live="polite">
        {countdownText(secondsLeft)}
      </p>
    </>
  );
}

function StatusList({ state, clock }: { state: Loadable<MeResponse>; clock: Clock }) {
  if (state.kind === "loading") return <p class="hint">Loading</p>;
  if (state.kind === "error") return <p class="error">{state.message}</p>;
  return (
    <>
      <ul class="rows" aria-label="Connected services">
        {statusRows(state.data, clock()).map((row) => (
          <li class="row" key={row.label}>
            <span>{row.label}</span>
            <span class="hint">{row.value}</span>
          </li>
        ))}
      </ul>
      {state.data.adapters.profile === "fake" && (
        <p class="note">Add your profile in Notion so briefs are about you.</p>
      )}
    </>
  );
}

export function PairTab({ api, clock }: Props) {
  const code = useLoadable(async () => fromResult(await api.createPairingCode(), (body) => body));
  const me = useLoadable(async () => fromResult(await api.me(), (body) => body));

  return (
    <>
      <section class="card">
        <h2 class="section-title">Pairing code</h2>
        <CodeView state={code.state} clock={clock} />
        <button type="button" class="button" onClick={code.reload}>
          New code
        </button>
        <ol class="steps">
          <li>Open Backchannel in the Even app.</li>
          <li>Enter the code on the phone page.</li>
        </ol>
      </section>
      <section class="card">
        <h2 class="section-title">Status</h2>
        <StatusList state={me.state} clock={clock} />
      </section>
    </>
  );
}
