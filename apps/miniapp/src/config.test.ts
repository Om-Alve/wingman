import { MINIAPP_PATHS } from "@backchannel/shared";
import { expect, test } from "vitest";
import { API_PREFIX, APP_BASE } from "../vite.config";

test("the Vite base and dev proxy use the shared Mini App paths", () => {
  expect([APP_BASE, API_PREFIX]).toEqual([MINIAPP_PATHS.app, MINIAPP_PATHS.api]);
});
