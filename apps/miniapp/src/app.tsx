import { useMemo, useState } from "preact/hooks";
import { type Api, authHeaderFor } from "./api";
import type { Clock } from "./clock";
import { IntrosTab } from "./intros-tab";
import { PairTab } from "./pair-tab";
import { PeopleTab } from "./people-tab";
import type { TelegramPort } from "./telegram";

type Tab = "pair" | "people" | "intros";

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "pair", label: "Pair" },
  { id: "people", label: "People" },
  { id: "intros", label: "Intros" },
];

type AppProps = { api: Api; telegram: TelegramPort; clock: Clock };

export function App({ api, telegram, clock }: AppProps) {
  const [tab, setTab] = useState<Tab>("pair");
  const [opened, setOpened] = useState<ReadonlySet<Tab>>(() => new Set<Tab>(["pair"]));

  const open = (next: Tab) => {
    setTab(next);
    setOpened((current) => (current.has(next) ? current : new Set([...current, next])));
  };

  const panel = (id: Tab) => {
    if (!opened.has(id)) return null;
    return (
      <div
        key={id}
        role="tabpanel"
        id={`panel-${id}`}
        aria-labelledby={`tab-${id}`}
        hidden={tab !== id}
      >
        {id === "pair" && <PairTab api={api} clock={clock} />}
        {id === "people" && <PeopleTab api={api} telegram={telegram} />}
        {id === "intros" && <IntrosTab api={api} clock={clock} />}
      </div>
    );
  };

  return (
    <main class="app">
      <header class="header">
        <h1 class="title">Backchannel</h1>
        {telegram.userName && <p class="hint">{telegram.userName}</p>}
      </header>
      <div class="tabs" role="tablist">
        {TABS.map(({ id, label }) => (
          <button
            type="button"
            role="tab"
            id={`tab-${id}`}
            key={id}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            class={tab === id ? "tab selected" : "tab"}
            onClick={() => open(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {TABS.map(({ id }) => panel(id))}
    </main>
  );
}

type RootProps = {
  telegram: TelegramPort;
  isDev: boolean;
  devName: string;
  connect(authHeader: string): Api;
  clock: Clock;
};

export function Root({ telegram, isDev, devName, connect, clock }: RootProps) {
  const authHeader = authHeaderFor({ initData: telegram.initData, isDev, devName });
  const api = useMemo(
    () => (authHeader === null ? null : connect(authHeader)),
    [authHeader, connect],
  );
  if (api === null) {
    return (
      <main class="app gate">
        <p>Open this page from the Backchannel bot in Telegram.</p>
      </main>
    );
  }
  return <App api={api} telegram={telegram} clock={clock} />;
}
