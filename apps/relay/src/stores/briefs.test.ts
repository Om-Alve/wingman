import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type Database, openDatabase } from "../db/database";
import { TIM_BRIEF } from "../testing";
import { type BriefStore, createBriefStore } from "./briefs";

const UID = "u_wearer";

const IF_ASKED = [
  {
    question: "Why an intern if you already ship apps?",
    answer: "I want to learn how Apple ships at scale. Which team would fit?",
  },
];

let db: Database;
let briefs: BriefStore;

beforeEach(() => {
  db = openDatabase(":memory:");
  briefs = createBriefStore(db);
});

afterEach(() => db.close());

describe("brief store", () => {
  test("a brief comes back with its prepared answers, for its own wearer only", () => {
    briefs.save(UID, { ...TIM_BRIEF, ifAsked: IF_ASKED });
    expect(briefs.get(UID, TIM_BRIEF.id)).toEqual({ ...TIM_BRIEF, ifAsked: IF_ASKED });
    expect(briefs.get("u_other", TIM_BRIEF.id)).toBeNull();
  });

  test("a brief saved again with its prepared answers comes back with them", () => {
    briefs.save(UID, { ...TIM_BRIEF, ifAsked: [] });
    briefs.save(UID, { ...TIM_BRIEF, ifAsked: IF_ASKED });
    expect(briefs.get(UID, TIM_BRIEF.id)).toEqual({ ...TIM_BRIEF, ifAsked: IF_ASKED });
    expect(db.prepare("SELECT COUNT(*) AS rows FROM briefs").get()).toEqual({ rows: 1 });
  });

  test("another wearer's save of the same id changes nothing", () => {
    briefs.save(UID, { ...TIM_BRIEF, ifAsked: [] });
    briefs.save("u_other", { ...TIM_BRIEF, ifAsked: IF_ASKED });
    expect(briefs.get(UID, TIM_BRIEF.id)).toEqual({ ...TIM_BRIEF, ifAsked: [] });
    expect(briefs.get("u_other", TIM_BRIEF.id)).toBeNull();
  });

  test("a brief stored before prepared answers existed loads with none", () => {
    const { ifAsked: _, ...before } = { ...TIM_BRIEF, ifAsked: IF_ASKED };
    db.prepare("INSERT INTO briefs (id, uid, brief_json, created_at) VALUES (?, ?, ?, ?)").run(
      before.id,
      UID,
      JSON.stringify(before),
      before.createdAt,
    );
    expect(JSON.parse(JSON.stringify(before))).not.toHaveProperty("ifAsked");
    expect(briefs.get(UID, TIM_BRIEF.id)).toEqual({ ...TIM_BRIEF, ifAsked: [] });
  });
});
