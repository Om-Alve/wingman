import { z } from "zod";
import type { Database } from "../db/database";

// The playbook of a wearer without a Notion playbook page: one line per lesson, as the debrief
// writes it.
export type LessonStore = {
  add(uid: string, lines: readonly string[], at: Date): void;
  // Newest first.
  newest(uid: string, limit: number): string[];
};

const RowSchema = z.object({ line: z.string() });

export function createLessonStore(db: Database): LessonStore {
  const insert = db.prepare("INSERT INTO lessons (uid, line, created_at) VALUES (?, ?, ?)");
  const select = db.prepare("SELECT line FROM lessons WHERE uid = ? ORDER BY id DESC LIMIT ?");
  return {
    add(uid, lines, at) {
      for (const line of lines) insert.run(uid, line, at.toISOString());
    },
    newest: (uid, limit) => select.all(uid, limit).map((row) => RowSchema.parse(row).line),
  };
}
