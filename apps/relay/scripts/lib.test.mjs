import { createServer } from "node:net";
import { afterEach, expect, test } from "vitest";
import { sparePort } from "./lib.mjs";

const held = [];

function hold(options) {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once("error", () => resolvePort(null));
    server.listen(options, () => {
      held.push(server);
      resolvePort(server.address().port);
    });
  });
}

function release(server) {
  return new Promise((r) => server.close(r));
}

async function heldPortWithFreeSuccessor() {
  for (;;) {
    const port = await hold({ port: 0 });
    if ((await hold({ port: port + 1 })) !== null) {
      await release(held.pop());
      return port;
    }
  }
}

afterEach(async () => {
  await Promise.all(held.splice(0).map(release));
});

test("skips a port another process holds and returns the next one", async () => {
  const port = await heldPortWithFreeSuccessor();
  expect(await sparePort({ first: port, last: port + 1 })).toBe(port + 1);
});

test("skips a port held only on the IPv6 wildcard, as a relay on macOS holds it", async () => {
  const port = await hold({ port: 0, host: "::", ipv6Only: true });
  await expect(sparePort({ first: port, last: port })).rejects.toThrow(
    `no free port from ${port} to ${port}`,
  );
});

test("starts from the given port even when an earlier one is free", async () => {
  const port = await heldPortWithFreeSuccessor();
  await release(held.pop());
  expect(await sparePort({ first: port, last: port + 1 }, port + 1)).toBe(port + 1);
});
