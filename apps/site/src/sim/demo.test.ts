import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textContents } from "../lens/page";
import { createDemo } from "./demo";

const lens = (demo: ReturnType<typeof createDemo>) =>
  textContents(demo.getSnapshot().page).join("\n");

describe("createDemo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays a whole run from a spoken sentence to saved writes", () => {
    const demo = createDemo();
    const notified = vi.fn();
    demo.subscribe(notified);
    expect(demo.getSnapshot().screen).toBe("home");
    expect(lens(demo)).toContain("Hold speak  Tap live  2xTap exit");

    // The snapshot is stable while nothing visible changes.
    vi.advanceTimersByTime(1000);
    const first = demo.getSnapshot();
    vi.advanceTimersByTime(1000);
    expect(demo.getSnapshot()).toBe(first);

    demo.input("hold_start");
    expect(demo.getSnapshot().screen).toBe("listening");
    expect(demo.getSnapshot().micOpen).toBe(true);
    expect(lens(demo)).toContain("Listening");
    demo.input("hold_end");
    expect(demo.getSnapshot().micOpen).toBe(false);
    expect(lens(demo)).toContain("Thinking");

    vi.advanceTimersByTime(1000);
    expect(demo.getSnapshot().screen).toBe("researching");
    expect(lens(demo)).toContain("Researching");

    vi.advanceTimersByTime(15_000);
    const briefed = demo.getSnapshot();
    expect(briefed.screen).toBe("brief");
    expect(briefed.brief?.person.name).toBe("Elena Volkova");
    expect(briefed.brief?.goal).toBe("get a Demo Day slot");
    expect(briefed.activity.map((event) => event.title)).toContain(
      `The mic heard: "${demo.defaultUtterance}"`,
    );
    expect(briefed.activity.map((event) => event.title)).toContain("LinkedIn reported.");

    demo.input("tap");
    expect(demo.getSnapshot().screen).toBe("live");
    expect(demo.getSnapshot().micOpen).toBe(true);
    vi.advanceTimersByTime(7000);
    const live = demo.getSnapshot();
    expect(live.heard[0]).toMatchObject({
      speaker: "them",
      text: "So what are you building on the glasses?",
      final: true,
      cue: { text: "I built a coach that shows me the next line to say in a meeting." },
    });
    expect(lens(demo)).toContain("Re: So what are you building on the glasses?");

    demo.input("double_tap");
    expect(lens(demo)).toContain("2xTap again to end");
    demo.input("double_tap");
    expect(demo.getSnapshot().micOpen).toBe(false);
    vi.advanceTimersByTime(3000);
    const debriefed = demo.getSnapshot();
    expect(debriefed.screen).toBe("debrief");
    expect(debriefed.debrief?.nextStep).toBe("Email Elena the traction numbers by Friday.");

    demo.input("tap");
    expect(demo.getSnapshot().screen).toBe("preview");
    demo.input("tap");
    expect(demo.getSnapshot().screen).toBe("countdown");
    vi.advanceTimersByTime(6000);
    const done = demo.getSnapshot();
    expect(done.screen).toBe("home");
    expect(lens(demo)).toContain("Saved 3/3");
    expect(done.saved.map(({ title, destination }) => [title, destination])).toEqual([
      ["Conversation with Elena Volkova", "conversations"],
      ["Elena Volkova", "people"],
      ["2 lessons", "playbook"],
    ]);
    expect(done.saved[2]?.lines[0]).toBe(
      "Bring retention numbers, not only user counts, to accelerator leads.",
    );
    expect(notified).toHaveBeenCalled();
  });

  it("resets to a fresh first screen and drops the old run's late messages", () => {
    const demo = createDemo();
    demo.input("hold_start");
    demo.input("hold_end");
    demo.reset();
    vi.advanceTimersByTime(20_000);
    const snapshot = demo.getSnapshot();
    expect(snapshot.screen).toBe("home");
    expect(snapshot.brief).toBeNull();
    expect(snapshot.activity).toEqual([]);
  });

  it("starts afresh when subscribed again after a dispose", () => {
    const demo = createDemo();
    const unsubscribe = demo.subscribe(() => {});
    demo.input("hold_start");
    unsubscribe();
    demo.dispose();
    demo.subscribe(() => {});
    vi.advanceTimersByTime(20_000);
    expect(demo.getSnapshot().screen).toBe("home");
    expect(demo.getSnapshot().micOpen).toBe(false);
    demo.dispose();
  });
});
