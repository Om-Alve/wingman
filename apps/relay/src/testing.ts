import { fixtureContact } from "./dev/seed";
import type { ServiceDeps } from "./services";

export const ELENA = fixtureContact("elena-volkova");
export const ALEX = fixtureContact("alex-chen");

export type FakeDeps = ServiceDeps & { setNow(iso: string): void; advance(ms: number): void };

export function fakeDeps(
  startIso: string,
  {
    ids = [],
    codes = [],
    tokens = [],
  }: { ids?: readonly string[]; codes?: readonly string[]; tokens?: readonly string[] } = {},
): FakeDeps {
  let now = new Date(startIso);
  let nextId = 0;
  let nextCode = 0;
  let nextToken = 0;
  return {
    now: () => now,
    newId: () => ids[nextId++] ?? `id_${nextId}`,
    randomCode: () => codes[nextCode++] ?? String(100_000 + nextCode),
    randomToken: () => tokens[nextToken++] ?? `token_${nextToken}`,
    setNow(iso) {
      now = new Date(iso);
    },
    advance(ms) {
      now = new Date(now.getTime() + ms);
    },
  };
}
