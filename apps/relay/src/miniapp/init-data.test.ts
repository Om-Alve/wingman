import { describe, expect, test } from "vitest";
import { TEST_BOT_TOKEN } from "../ports/intercepted-bot";
import { validateInitData } from "./init-data";
import { signInitData, telegramUserJson } from "./testing";

const AUTH_DATE = 1_764_064_800;
const AT_AUTH = new Date(AUTH_DATE * 1000);
const DAY_SECONDS = 24 * 60 * 60;
const ADA_JSON = telegramUserJson({
  id: 42,
  first_name: "Ada",
  last_name: "Wearer",
  username: "ada_w",
});
const ADA = { id: 42, firstName: "Ada", lastName: "Wearer", username: "ada_w" };

const FIELDS = {
  query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
  user: ADA_JSON,
  auth_date: String(AUTH_DATE),
};

function secondsAfterAuth(seconds: number): Date {
  return new Date((AUTH_DATE + seconds) * 1000);
}

function withParam(initData: string, key: string, value: string | null): string {
  const params = new URLSearchParams(initData);
  if (value === null) params.delete(key);
  else params.set(key, value);
  return params.toString();
}

describe("validateInitData", () => {
  test("accepts data signed with the documented algorithm and returns the user", () => {
    expect(validateInitData(signInitData(FIELDS, TEST_BOT_TOKEN), TEST_BOT_TOKEN, AT_AUTH)).toEqual(
      { ok: true, user: ADA },
    );
  });

  test("a user with only an id and first name keeps just those", () => {
    const initData = signInitData(
      { ...FIELDS, user: telegramUserJson({ id: 7, first_name: "Nomad" }) },
      TEST_BOT_TOKEN,
    );
    expect(validateInitData(initData, TEST_BOT_TOKEN, AT_AUTH)).toEqual({
      ok: true,
      user: { id: 7, firstName: "Nomad" },
    });
  });

  test("a fixed vector computed once by an independent Python implementation validates", () => {
    const initData =
      "query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A279058397%2C%22first_name%22%3A%22Vladislav%22%2C%22last_name%22%3A%22Kibenko%22%2C%22username%22%3A%22vdkfrost%22%2C%22language_code%22%3A%22en%22%2C%22allows_write_to_pm%22%3Atrue%7D&auth_date=1764064800&signature=6fbdaab833d39f54518bd5c3eb3f511d035e68cb&hash=a6cff938c6060f8737587f6d6c3d2868b37033818ad5645d6919b793c6d422ea";
    expect(
      validateInitData(
        initData,
        "123456789:AAH4fakeFAKEfake_fake-FAKEfake12345678",
        new Date("2025-11-25T11:00:00.000Z"),
      ),
    ).toEqual({
      ok: true,
      user: { id: 279058397, firstName: "Vladislav", lastName: "Kibenko", username: "vdkfrost" },
    });
  });

  test("a flipped hash character is bad_hash", () => {
    const initData = signInitData(FIELDS, TEST_BOT_TOKEN);
    const hash = new URLSearchParams(initData).get("hash") ?? "";
    const flipped = `${hash[0] === "a" ? "b" : "a"}${hash.slice(1)}`;
    expect(validateInitData(withParam(initData, "hash", flipped), TEST_BOT_TOKEN, AT_AUTH)).toEqual(
      { ok: false, reason: "bad_hash" },
    );
  });

  test("a changed field is bad_hash", () => {
    const initData = signInitData(FIELDS, TEST_BOT_TOKEN);
    const forged = withParam(
      initData,
      "user",
      telegramUserJson({ id: 43, first_name: "Ada", last_name: "Wearer", username: "ada_w" }),
    );
    expect(validateInitData(forged, TEST_BOT_TOKEN, AT_AUTH)).toEqual({
      ok: false,
      reason: "bad_hash",
    });
  });

  test("an added field is bad_hash", () => {
    const initData = `${signInitData(FIELDS, TEST_BOT_TOKEN)}&start_param=admin`;
    expect(validateInitData(initData, TEST_BOT_TOKEN, AT_AUTH)).toEqual({
      ok: false,
      reason: "bad_hash",
    });
  });

  test("a different bot token is bad_hash", () => {
    const otherToken = "987654321:BBH4fakeFAKEfake_fake-FAKEfake87654321";
    expect(validateInitData(signInitData(FIELDS, otherToken), TEST_BOT_TOKEN, AT_AUTH)).toEqual({
      ok: false,
      reason: "bad_hash",
    });
  });

  test("auth_date exactly 24 hours old passes and one second older is expired", () => {
    const initData = signInitData(FIELDS, TEST_BOT_TOKEN);
    expect(validateInitData(initData, TEST_BOT_TOKEN, secondsAfterAuth(DAY_SECONDS))).toEqual({
      ok: true,
      user: ADA,
    });
    expect(validateInitData(initData, TEST_BOT_TOKEN, secondsAfterAuth(DAY_SECONDS + 1))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  test("maxAgeSeconds overrides the 24-hour limit", () => {
    const initData = signInitData(FIELDS, TEST_BOT_TOKEN);
    expect(validateInitData(initData, TEST_BOT_TOKEN, secondsAfterAuth(60), 60)).toEqual({
      ok: true,
      user: ADA,
    });
    expect(validateInitData(initData, TEST_BOT_TOKEN, secondsAfterAuth(61), 60)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  test.each([
    ["an empty string", ""],
    ["a missing hash", withParam(signInitData(FIELDS, TEST_BOT_TOKEN), "hash", null)],
    [
      "a hash that is not 64 hex digits",
      withParam(signInitData(FIELDS, TEST_BOT_TOKEN), "hash", "zz"),
    ],
    [
      "a missing auth_date, even when signed",
      signInitData({ query_id: FIELDS.query_id, user: ADA_JSON }, TEST_BOT_TOKEN),
    ],
    [
      "a non-numeric auth_date, even when signed",
      signInitData({ ...FIELDS, auth_date: "yesterday" }, TEST_BOT_TOKEN),
    ],
    [
      "a repeated field",
      `${signInitData(FIELDS, TEST_BOT_TOKEN)}&user=${encodeURIComponent(ADA_JSON)}`,
    ],
  ])("%s is malformed", (_label, initData) => {
    expect(validateInitData(initData, TEST_BOT_TOKEN, AT_AUTH)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  test.each([
    ["a missing user", { query_id: FIELDS.query_id, auth_date: FIELDS.auth_date }],
    ["a user that is not JSON", { ...FIELDS, user: "{id:42" }],
    ["a user without first_name", { ...FIELDS, user: JSON.stringify({ id: 42 }) }],
    [
      "a user with a string id",
      { ...FIELDS, user: JSON.stringify({ id: "42", first_name: "Ada" }) },
    ],
  ])("%s is no_user", (_label, fields) => {
    expect(validateInitData(signInitData(fields, TEST_BOT_TOKEN), TEST_BOT_TOKEN, AT_AUTH)).toEqual(
      { ok: false, reason: "no_user" },
    );
  });
});
