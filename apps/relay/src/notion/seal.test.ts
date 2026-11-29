import { expect, test } from "vitest";
import { createSealer } from "./seal";

const KEY = Buffer.alloc(32, 7);

test("what a key seals it opens again, and the sealed text shows nothing of it", () => {
  const sealer = createSealer(KEY);
  const sealed = sealer.seal('{"accessToken":"secret_abc"}');
  expect(sealed).not.toContain("secret_abc");
  expect(Buffer.from(sealed, "base64").toString("latin1")).not.toContain("secret_abc");
  expect(sealer.open(sealed)).toBe('{"accessToken":"secret_abc"}');
});

test("sealing the same text twice gives different sealed text", () => {
  const sealer = createSealer(KEY);
  expect(sealer.seal("same")).not.toBe(sealer.seal("same"));
});

test("another key, a changed value, and something never sealed all open as nothing", () => {
  const sealed = createSealer(KEY).seal("tokens");
  expect(createSealer(Buffer.alloc(32, 8)).open(sealed)).toBeNull();
  const bytes = Buffer.from(sealed, "base64");
  bytes[bytes.byteLength - 1] = (bytes[bytes.byteLength - 1] ?? 0) ^ 1;
  expect(createSealer(KEY).open(bytes.toString("base64"))).toBeNull();
  expect(createSealer(KEY).open("not sealed")).toBeNull();
});

test("a key of the wrong length is refused", () => {
  expect(() => createSealer(Buffer.alloc(16))).toThrow("32 bytes");
});
