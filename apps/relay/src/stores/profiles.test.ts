import { expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { createPairing } from "../pairing/pairing";
import { fakeDeps } from "../testing";
import { createProfileStore } from "./profiles";

test("a wearer's typed profile starts empty, is saved with their name, and is theirs alone", () => {
  const db = openDatabase(":memory:");
  const pairing = createPairing(db, fakeDeps("2026-11-29T10:00:00.000Z", { ids: ["u_a", "u_b"] }));
  const profiles = createProfileStore(db);
  pairing.signUp("Ada");
  pairing.signUp("Bo");

  expect(profiles.get("u_a")).toEqual({ name: "Ada", profile: "" });
  profiles.save("u_a", { name: "Ada Lovelace", profile: "I build engines." });
  expect(profiles.get("u_a")).toEqual({ name: "Ada Lovelace", profile: "I build engines." });
  expect(pairing.userName("u_a")).toBe("Ada Lovelace");
  expect(profiles.get("u_b")).toEqual({ name: "Bo", profile: "" });
  expect(profiles.get("u_nobody")).toBeNull();
});
