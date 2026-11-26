import { describe, expect, test } from "vitest";
import { createScriptedStt, type LiveSegment } from "./stt";

const FRAME = new Uint8Array(3200);

function interimLog() {
  const calls: string[] = [];
  return { calls, options: { hints: [], onInterim: (text: string) => calls.push(text) } };
}

describe("scripted stt", () => {
  test("finish resolves the scripted transcripts in order, then an empty string", async () => {
    const stt = createScriptedStt();
    stt.script(["first one", "second"]);
    const { options } = interimLog();

    expect(await stt.open(options).finish()).toBe("first one");
    expect(await stt.open(options).finish()).toBe("second");
    expect(await stt.open(options).finish()).toBe("");
  });

  test("script replaces the queue", async () => {
    const stt = createScriptedStt();
    stt.script(["dropped"]);
    stt.script(["kept"]);
    expect(await stt.open(interimLog().options).finish()).toBe("kept");
  });

  test("counts frames and bytes per stream and keeps the last finished stream's counts", async () => {
    const stt = createScriptedStt();
    expect(stt.lastFinished()).toBeNull();

    const first = stt.open(interimLog().options);
    first.write(FRAME);
    first.write(FRAME);
    first.write(new Uint8Array(100));
    const second = stt.open(interimLog().options);
    second.write(FRAME);

    await first.finish();
    expect(stt.lastFinished()).toEqual({ frames: 3, bytes: 6500 });
    await second.finish();
    expect(stt.lastFinished()).toEqual({ frames: 1, bytes: 3200 });
  });

  test("the first frame sends the first word of a multi-word transcript as an interim, once", () => {
    const stt = createScriptedStt();
    stt.script(["Intro Elena to Alex"]);
    const log = interimLog();
    const stream = stt.open(log.options);

    expect(log.calls).toEqual([]);
    stream.write(FRAME);
    stream.write(FRAME);
    expect(log.calls).toEqual(["Intro"]);
  });

  test("a one-word transcript sends no interim", () => {
    const stt = createScriptedStt();
    stt.script(["Elena"]);
    const log = interimLog();
    stt.open(log.options).write(FRAME);
    expect(log.calls).toEqual([]);
  });

  test("abort leaves the queue and the last counts untouched", async () => {
    const stt = createScriptedStt();
    stt.script(["kept for later"]);
    const aborted = stt.open(interimLog().options);
    aborted.write(FRAME);
    aborted.abort();
    aborted.write(FRAME);

    expect(stt.lastFinished()).toBeNull();
    expect(await stt.open(interimLog().options).finish()).toBe("kept for later");
    expect(stt.lastFinished()).toEqual({ frames: 0, bytes: 0 });
  });
});

describe("scripted live stt", () => {
  function openLive(stt: ReturnType<typeof createScriptedStt>) {
    const segments: LiveSegment[] = [];
    const stream = stt.openLive({
      hints: [],
      onSegment: (segment) => segments.push(segment),
      onError: () => undefined,
    });
    return { stream, segments };
  }

  test("emits each scripted segment once the stream has received its frame count", () => {
    const stt = createScriptedStt();
    stt.scriptLive([
      { afterFrames: 1, speaker: 0, text: "Hi", final: false, turnEnd: false },
      { afterFrames: 3, speaker: 0, text: "Hi, I'm Om.", final: true, turnEnd: true },
      { afterFrames: 3, speaker: 1, text: "Nice to meet you.", final: true, turnEnd: true },
    ]);
    const { stream, segments } = openLive(stt);

    stream.write(FRAME);
    expect(segments).toEqual([{ speaker: 0, text: "Hi", final: false, turnEnd: false }]);
    stream.write(FRAME);
    expect(segments).toHaveLength(1);
    stream.write(FRAME);
    stream.write(FRAME);
    expect(segments).toEqual([
      { speaker: 0, text: "Hi", final: false, turnEnd: false },
      { speaker: 0, text: "Hi, I'm Om.", final: true, turnEnd: true },
      { speaker: 1, text: "Nice to meet you.", final: true, turnEnd: true },
    ]);
  });

  test("frames count from when the script is set, so an open stream can be scripted later", () => {
    const stt = createScriptedStt();
    const { stream, segments } = openLive(stt);
    stream.write(FRAME);
    stream.write(FRAME);
    stt.scriptLive([{ afterFrames: 1, speaker: null, text: "Later", final: true, turnEnd: false }]);
    stream.write(FRAME);

    expect(segments).toEqual([{ speaker: null, text: "Later", final: true, turnEnd: false }]);
  });

  test("a closed stream emits nothing more", async () => {
    const stt = createScriptedStt();
    stt.scriptLive([{ afterFrames: 1, speaker: 0, text: "Hi", final: true, turnEnd: true }]);
    const { stream, segments } = openLive(stt);
    await stream.close();
    stream.write(FRAME);

    expect(segments).toEqual([]);
  });
});
