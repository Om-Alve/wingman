import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ApiResult } from "./api";

export type Loadable<T> =
  | { kind: "loading" }
  | { kind: "ready"; data: T }
  | { kind: "error"; message: string };

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  unauthorized: "Telegram sign-in was not accepted. Reopen this page from the Backchannel bot.",
  network: "Cannot reach Backchannel. Check your connection and try again.",
  bad_response: "Backchannel sent something unexpected. Try again.",
};

export function errorMessage(code: string): string {
  return ERROR_MESSAGES[code] ?? `Something went wrong (${code}). Try again.`;
}

export function fromResult<R extends { ok: true }, T>(
  result: ApiResult<R>,
  pick: (body: R) => T,
): Loadable<T> {
  return result.ok
    ? { kind: "ready", data: pick(result) }
    : { kind: "error", message: errorMessage(result.error) };
}

export type Served<T> = { kind: "served"; data: T } | { kind: "not_served" };

const NOT_SERVED_STATUS = 404;

export function fromServedResult<R extends { ok: true }, T>(
  result: ApiResult<R>,
  pick: (body: R) => T,
): Loadable<Served<T>> {
  if (result.ok) return { kind: "ready", data: { kind: "served", data: pick(result) } };
  if (result.status === NOT_SERVED_STATUS) return { kind: "ready", data: { kind: "not_served" } };
  return { kind: "error", message: errorMessage(result.error) };
}

export type LoadableHandle<T> = {
  state: Loadable<T>;
  reload(): void;
  setData(data: T): void;
  update(change: (data: T) => T): void;
};

export function useLoadable<T>(load: () => Promise<Loadable<T>>): LoadableHandle<T> {
  const [state, setState] = useState<Loadable<T>>({ kind: "loading" });
  const loadRef = useRef(load);
  loadRef.current = load;
  const ticket = useRef(0);

  const reload = useCallback(() => {
    const mine = ++ticket.current;
    setState({ kind: "loading" });
    void loadRef.current().then((next) => {
      if (mine === ticket.current) setState(next);
    });
  }, []);

  const setData = useCallback((data: T) => {
    ticket.current++;
    setState({ kind: "ready", data });
  }, []);

  const update = useCallback((change: (data: T) => T) => {
    setState((current) =>
      current.kind === "ready" ? { kind: "ready", data: change(current.data) } : current,
    );
  }, []);

  useEffect(() => reload(), [reload]);

  return { state, reload, setData, update };
}
