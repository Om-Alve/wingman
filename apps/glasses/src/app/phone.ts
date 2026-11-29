import type { LinkStatus } from "./state";

// The phone page's one status line: whether anything the wearer does can reach the relay.
const LINK_STATUS: Record<LinkStatus, string> = {
  fixture: "Sample conversation. Nothing is sent anywhere.",
  unpaired: "Not set up. Enter your name below, or tap the glasses to try a sample.",
  connecting: "Connecting to the relay...",
  online: "Connected.",
  offline: "Relay offline. Reconnecting...",
};

export const linkStatusText = (link: LinkStatus): string => LINK_STATUS[link];
