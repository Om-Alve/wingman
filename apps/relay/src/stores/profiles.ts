import { z } from "zod";
import type { Database } from "../db/database";

// What a wearer typed about themselves on the phone page. An empty profile is one never typed.
export type TypedProfile = { name: string; profile: string };

export type ProfileStore = {
  get(uid: string): TypedProfile | null;
  save(uid: string, typed: TypedProfile): void;
};

const RowSchema = z.object({ name: z.string(), profile: z.string() });

export function createProfileStore(db: Database): ProfileStore {
  const select = db.prepare("SELECT name, profile FROM users WHERE uid = ?");
  const update = db.prepare("UPDATE users SET name = ?, profile = ? WHERE uid = ?");
  return {
    get(uid) {
      const row = select.get(uid);
      return row === undefined ? null : RowSchema.parse(row);
    },
    save(uid, { name, profile }) {
      update.run(name, profile, uid);
    },
  };
}
