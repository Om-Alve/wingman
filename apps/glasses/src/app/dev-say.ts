import type { LinkStatus } from "./state";

// Dev builds accept ?say=<text>, which a script uses to ask for a brief without a microphone,
// and ?stage=<text>, which types it into the phone's Prepare a brief form.
export type DevSay = { kind: "waiting"; text: string } | { kind: "spent" };

export function devSay(params: URLSearchParams, dev: boolean, key = "say"): DevSay {
  const text = params.get(key)?.trim() ?? "";
  return dev && text !== "" ? { kind: "waiting", text } : { kind: "spent" };
}

// The fixture link answers from the start, as a relay link does once it is online.
const READY: ReadonlySet<LinkStatus> = new Set(["online", "fixture"]);

export function sayOnLink(say: DevSay, link: LinkStatus): { say: DevSay; send: string | null } {
  return say.kind === "waiting" && READY.has(link)
    ? { say: { kind: "spent" }, send: say.text }
    : { say, send: null };
}
