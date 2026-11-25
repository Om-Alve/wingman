import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export function createMemoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const values = new Map(Object.entries(initial));
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
}

type StorageBridge = Pick<EvenAppBridge, "getLocalStorage" | "setLocalStorage">;

// The bridge has no delete call and returns an empty string for a missing key, so removing
// a key stores the empty string.
export function createBridgeStore(bridge: StorageBridge): KeyValueStore {
  const write = async (key: string, value: string) => {
    if (!(await bridge.setLocalStorage(key, value))) {
      throw new Error(`setLocalStorage refused ${key}`);
    }
  };
  return {
    get: async (key) => {
      const value = await bridge.getLocalStorage(key);
      return value === "" ? null : value;
    },
    set: write,
    remove: (key) => write(key, ""),
  };
}
