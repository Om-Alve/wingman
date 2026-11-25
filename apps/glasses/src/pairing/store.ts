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

export type WebStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// The simulator loses bridge storage on restart while the WebView's localStorage survives, so
// every value is mirrored into both. The bridge has no delete call and returns an empty string
// for a missing key, so removing a key stores the empty string there. A bridge failure only
// warns: the localStorage copy still holds the value.
export function createBridgeStore(bridge: StorageBridge, local: WebStorage): KeyValueStore {
  const warn = (call: string, key: string, reason: unknown) =>
    console.warn(`[backchannel] ${call} ${key} failed: ${String(reason)}`);

  const writeBridge = async (key: string, value: string) => {
    const failure = await bridge.setLocalStorage(key, value).then(
      (accepted) => (accepted ? null : "refused"),
      (error: unknown) => error,
    );
    if (failure !== null) warn("setLocalStorage", key, failure);
  };

  return {
    get: async (key) => {
      const bridged = await bridge.getLocalStorage(key).catch((error: unknown) => {
        warn("getLocalStorage", key, error);
        return "";
      });
      return bridged === "" ? local.getItem(key) : bridged;
    },
    set: async (key, value) => {
      local.setItem(key, value);
      await writeBridge(key, value);
    },
    remove: async (key) => {
      local.removeItem(key);
      await writeBridge(key, "");
    },
  };
}
