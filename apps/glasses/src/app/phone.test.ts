import { expect, test } from "vitest";
import { linkStatusText } from "./phone";

test.each([
  ["fixture", "Sample conversation. Nothing is sent anywhere."],
  ["unpaired", "Not set up. Tap Get started below, or tap the glasses to try a sample."],
  ["connecting", "Connecting to the relay..."],
  ["online", "Connected."],
  ["offline", "Relay offline. Reconnecting..."],
] as const)("the phone status while %s", (link, text) => {
  expect(linkStatusText(link)).toBe(text);
});
