import { describe, expect, test } from "vitest";
import { TIM_BRIEF } from "../testing";
import {
  CUE_EARLY_SYSTEM,
  CUE_SYSTEM,
  CUE_WRITE_SYSTEM,
  type CueAnswer,
  type CueInput,
  type CueTurn,
  cueByRules,
  cueSystem,
  cueUserMessage,
  cutCue,
  type ParsedCue,
  parseCueAnswer,
  parseCueLine,
  recentTranscript,
  toPrintableAscii,
} from "./cue";

describe("parseCueLine", () => {
  test.each<[string, ParsedCue | null]>([
    ["SAY: I built StudyLoop.", { type: "cue", cue: { kind: "say", text: "I built StudyLoop." } }],
    [
      "ask: What do interns work on?",
      { type: "cue", cue: { kind: "ask", text: "What do interns work on?" } },
    ],
    [
      "Fact:He joined Apple in 1998.",
      { type: "cue", cue: { kind: "fact", text: "He joined Apple in 1998." } },
    ],
    [
      "STEER :  Back to the internship.",
      { type: "cue", cue: { kind: "steer", text: "Back to the internship." } },
    ],
    ["NONE", { type: "none" }],
    ["none.", { type: "none" }],
    ['"SAY: Hi Tim."', { type: "cue", cue: { kind: "say", text: "Hi Tim." } }],
    [
      "SAY: \u201cI ship every week.\u201d",
      { type: "cue", cue: { kind: "say", text: "I ship every week." } },
    ],
    ["- ASK: Any advice?", { type: "cue", cue: { kind: "ask", text: "Any advice?" } }],
    ["-- NONE", { type: "none" }],
    [
      "\n\n  SAY: First line.\nSAY: Second line.",
      { type: "cue", cue: { kind: "say", text: "First line." } },
    ],
    [
      "SAY: It\u2019s live \u2014 1,200 users\u2026",
      { type: "cue", cue: { kind: "say", text: "It's live - 1,200 users..." } },
    ],
    ["Say this: hello", null],
    ["I think you should ask about interns.", null],
    ["SAY:", null],
    ['SAY: ""', null],
    ["", null],
    ["   \n  ", null],
    ["NONE of that", null],
    ["TIP: smile", null],
  ])("%j", (raw, expected) => {
    expect(parseCueLine(raw)).toEqual(expected);
  });

  test("a long cue is cut at 140 characters on a word boundary", () => {
    const words = Array.from({ length: 40 }, (_, n) => `word${n}`).join(" ");
    const parsed = parseCueLine(`SAY: ${words}`);
    const text = parsed?.type === "cue" ? parsed.cue.text : "";
    expect(text.length).toBeLessThanOrEqual(140);
    expect(text).toBe(words.slice(0, words.lastIndexOf(" ", 140)));
  });
});

describe("parseCueAnswer", () => {
  test.each<[string, CueAnswer | null]>([
    [
      "WHO: THEM\nASK: What do interns ship?",
      { who: "them", cue: { kind: "ask", text: "What do interns ship?" } },
    ],
    ["WHO: ME\nNONE", { who: "me", cue: null }],
    [
      "who: unsure\nSAY: I built smolGPT.",
      { who: "unsure", cue: { kind: "say", text: "I built smolGPT." } },
    ],
    [
      "\n  WHO: Them.\n\n  STEER: Back to the internship.  ",
      { who: "them", cue: { kind: "steer", text: "Back to the internship." } },
    ],
    ["SAY: First the cue.\nWHO: ME", { who: "me", cue: { kind: "say", text: "First the cue." } }],
    ["- WHO: ME\n- NONE", { who: "me", cue: null }],
    ["WHO: ME", { who: "me", cue: null }],
    ["ASK: Any advice?", { who: "unsure", cue: { kind: "ask", text: "Any advice?" } }],
    ["NONE", { who: "unsure", cue: null }],
    ["WHO: BOTH\nSAY: Hi.", { who: "unsure", cue: { kind: "say", text: "Hi." } }],
    ["WHO: THEM\nI think you should ask about interns.", { who: "them", cue: null }],
    ["I think you should ask about interns.", null],
    ["", null],
  ])("%j", (raw, expected) => {
    expect(parseCueAnswer(raw)).toEqual(expected);
  });
});

describe("CUE_SYSTEM", () => {
  test("forbids answering for the wearer about an experience the profile cannot know", () => {
    expect(CUE_SYSTEM).toContain(
      "Never answer for the wearer about an experience the profile cannot know, such as whether they saw, attended, read, or enjoyed something. Give a STEER or NONE instead.",
    );
  });

  test("asks who spoke, and forbids repeating what was shown or said", () => {
    expect(CUE_SYSTEM).toContain(
      "Line 1 says who spoke the newest transcript line: WHO: ME for the wearer, WHO: THEM for the other person, or WHO: UNSURE.",
    );
    expect(CUE_SYSTEM).toContain(
      "Once the ask has been made, do not suggest it again unless the other person avoided it, and then say so in a STEER.",
    );
  });
});

describe("toPrintableAscii", () => {
  test.each([
    ["\u2018single\u2019 \u201cdouble\u201d", "'single' \"double\""],
    ["en\u2013dash 2020\u20132021 minus\u22121", "en-dash 2020-2021 minus-1"],
    ["did\u2014I'd", "did - I'd"],
    ["Swift \u2014 and TypeScript", "Swift - and TypeScript"],
    ["\u2014 opening dash", "- opening dash"],
    ["wait\u2026", "wait..."],
    ["caf\u00e9 \u2764\ufe0f ok", "caf ok"],
    ["tab\there\nnew  line", "tab here new line"],
    ["  plain ASCII stays.  ", "plain ASCII stays."],
  ])("%j becomes %j", (raw, expected) => {
    expect(toPrintableAscii(raw)).toBe(expected);
  });
});

describe("cutCue", () => {
  test.each([
    ["short", 10, "short"],
    ["one two three", 9, "one two"],
    ["one two three", 7, "one two"],
    ["unbreakable", 5, "unbre"],
  ])("%j at %d is %j", (text, max, expected) => {
    expect(cutCue(text, max)).toBe(expected);
  });
});

const INPUT: CueInput = {
  goal: "an internship",
  wearer: { name: "Om Alve", summary: "Built StudyLoop, 1,200 weekly users." },
  brief: TIM_BRIEF,
  turns: [],
  cues: [],
  avoid: [],
  voiceSays: null,
  trigger: "requested",
};

const said = (speaker: CueTurn["speaker"], voice: number | null, text: string): CueTurn => ({
  speaker,
  text,
  voice,
});

describe("cueByRules", () => {
  test.each<[string, Partial<CueInput>, CueAnswer["cue"]]>([
    [
      "a request before they spoke says the opener",
      {},
      { kind: "say", text: "Tim, the Swift Student Challenge post made me want to say hello." },
    ],
    [
      "with no brief, a request before they spoke says a plain introduction",
      { brief: null, goal: "" },
      { kind: "say", text: "Introduce yourself and say why you came over." },
    ],
    [
      "a question from them says the first angle line without its prefix",
      { turns: [said("them", null, "What have you built?")], trigger: "them_spoke" },
      { kind: "say", text: "StudyLoop has 1,200 weekly users, the shipping record he asks for." },
    ],
    [
      "a question with no angle says the ask",
      {
        brief: { ...TIM_BRIEF, angle: [] },
        turns: [said("them", null, "How can I help?")],
        trigger: "them_spoke",
      },
      { kind: "say", text: "Could I apply for a software engineering internship next summer?" },
    ],
    [
      "a question after the angle line was cued says the next answer not cued yet",
      {
        brief: { ...TIM_BRIEF, angle: ["You: First angle.", "Second angle."] },
        turns: [said("them", null, "And?")],
        cues: [{ kind: "say", text: "First angle." }],
        trigger: "them_spoke",
      },
      { kind: "say", text: "Second angle." },
    ],
    [
      "a question after every answer was cued gets no cue",
      {
        brief: { ...TIM_BRIEF, angle: ["First angle."], ask: "" },
        turns: [said("them", null, "And?")],
        cues: [{ kind: "say", text: "First angle." }],
        trigger: "them_spoke",
      },
      null,
    ],
    [
      "a statement from them gets no cue",
      { turns: [said("them", null, "Nice to meet you.")], trigger: "them_spoke" },
      null,
    ],
    [
      "a request after a statement asks the ask",
      { turns: [said("them", null, "Nice to meet you.")] },
      { kind: "ask", text: "Could I apply for a software engineering internship next summer?" },
    ],
    [
      "a request after the ask was used steers back to the goal",
      {
        turns: [said("them", null, "Nice to meet you.")],
        cues: [
          { kind: "ask", text: "Could I apply for a software engineering internship next summer?" },
        ],
      },
      { kind: "steer", text: "Bring it back to: an internship" },
    ],
    [
      "a request with no brief and no goal gets nothing",
      { brief: null, goal: "", turns: [said("them", null, "So.")] },
      null,
    ],
  ])("%s", (_label, overrides, expected) => {
    expect(cueByRules({ ...INPUT, ...overrides }).cue).toEqual(expected);
  });

  test.each<[string, CueTurn[], CueAnswer["who"]]>([
    [
      "the first voice heard is the wearer",
      [said("unknown", 0, "Hi."), said("unknown", 0, "I'm Om.")],
      "me",
    ],
    [
      "any other voice is the other person",
      [said("me", 0, "Hi."), said("unknown", 3, "Hello.")],
      "them",
    ],
    ["no voice ids, no reading", [said("unknown", null, "Hi.")], "unsure"],
    ["nothing said yet", [], "unsure"],
  ])("who: %s", (_label, turns, who) => {
    expect(cueByRules({ ...INPUT, turns }).who).toBe(who);
  });

  test("a question from a voice the rules read as theirs gets the angle line", () => {
    expect(
      cueByRules({
        ...INPUT,
        turns: [said("me", 0, "Hi Tim."), said("unknown", 1, "What have you built?")],
        trigger: "them_spoke",
      }),
    ).toEqual({
      who: "them",
      cue: {
        kind: "say",
        text: "StudyLoop has 1,200 weekly users, the shipping record he asks for.",
      },
    });
  });

  test("a line to avoid is skipped like a line already cued", () => {
    expect(
      cueByRules({
        ...INPUT,
        turns: [said("them", null, "Nice to meet you.")],
        avoid: ["Could I apply for a software engineering internship next summer?"],
      }).cue,
    ).toEqual({ kind: "steer", text: "Bring it back to: an internship" });
  });
});

describe("cue prompt", () => {
  test("the transcript keeps the newest 12 turns, oldest first", () => {
    const turns = Array.from({ length: 15 }, (_, n) =>
      said(n % 2 === 0 ? "me" : "them", n % 2, `line ${n}`),
    );
    const lines = recentTranscript(turns);
    expect(lines).toHaveLength(12);
    expect(lines[0]).toBe("Them: line 3");
    expect(lines.at(-1)).toBe("Wearer: line 14");
  });

  test("the transcript stops at 1,800 characters, and an overlong newest turn keeps its end", () => {
    const long = (text: string) => said("them", 1, text.repeat(500));
    expect(recentTranscript([long("a"), long("b"), said("me", 0, "x".repeat(1_000))])).toEqual([
      `Them: ${"b".repeat(500)}`,
      `Wearer: ${"x".repeat(1_000)}`,
    ]);
    const newest = recentTranscript([said("unknown", null, `${"y".repeat(2_000)}END`)]);
    expect(newest).toEqual([`${"y".repeat(1_797)}END`]);
  });

  test("the user message carries the goal, profile, brief, what was shown and said, and transcript", () => {
    expect(
      cueUserMessage({
        ...INPUT,
        turns: [
          said("me", 0, "Hi Tim."),
          said("them", 1, "What do you build?"),
          said("me", 0, "I built StudyLoop."),
          said("unknown", 0, "It has 1,200 weekly users."),
        ],
        cues: [{ kind: "say", text: "Lead with StudyLoop." }],
        avoid: ["Lead with StudyLoop.", "Start with StudyLoop."],
        voiceSays: "me",
        trigger: "them_spoke",
      }),
    ).toBe(
      [
        "Goal: an internship",
        "Now: Someone just finished speaking.",
        "",
        "Wearer: Om Alve",
        "Wearer profile:",
        "Built StudyLoop, 1,200 weekly users.",
        "",
        "Brief on Tim Cook, Apple:",
        "Headline: CEO of Apple",
        "Hooks:",
        "- Praised Swift Student Challenge winners (LinkedIn, Nov 18)",
        "Angle:",
        "- You: StudyLoop has 1,200 weekly users, the shipping record he asks for.",
        "Avoid:",
        "- Do not pitch a product",
        "Lessons:",
        "- Lead with something you built.",
        "",
        "Lines the lens has shown the wearer, oldest first:",
        "- OPENER: Tim, the Swift Student Challenge post made me want to say hello.",
        "- THE ASK: Could I apply for a software engineering internship next summer?",
        "- SAY: Lead with StudyLoop.",
        "",
        "Things the wearer has already said, oldest first:",
        "- Hi Tim.",
        "- I built StudyLoop.",
        "",
        "Your last cue repeated these. Suggest something else:",
        "- Lead with StudyLoop.",
        "- Start with StudyLoop.",
        "",
        "Transcript, newest last:",
        "Wearer: Hi Tim.",
        "Them: What do you build?",
        "Wearer: I built StudyLoop.",
        "Unknown: It has 1,200 weekly users.",
        "",
        "Voice note: the newest line's voice has carried the wearer's recent lines.",
      ].join("\n"),
    );
  });

  test("with no profile, brief, cues, or turns, the message says so", () => {
    expect(cueUserMessage({ ...INPUT, goal: "", wearer: null, brief: null })).toBe(
      [
        "Goal: (none stated)",
        "Now: The wearer tapped for a cue. The newest line may be either person's.",
        "",
        "Wearer profile: (none)",
        "",
        "Brief: (none)",
        "",
        "Lines the lens has shown the wearer, oldest first:",
        "(none)",
        "",
        "Things the wearer has already said, oldest first:",
        "(none)",
        "",
        "Transcript, newest last:",
        "(nothing yet)",
      ].join("\n"),
    );
  });

  test("with a decided kind the model only writes the line, told what kind of line it answers", () => {
    const input: CueInput = {
      ...INPUT,
      turns: [said("them", 1, "Why hire a student?")],
      trigger: "them_spoke",
      kind: "objection",
    };
    expect(cueSystem(input)).toBe(CUE_WRITE_SYSTEM);
    expect(cueSystem({ ...input, kind: undefined })).toBe(CUE_SYSTEM);
    expect(CUE_WRITE_SYSTEM).not.toContain("WHO");
    expect(cueUserMessage(input).split("\n").slice(0, 2)).toEqual([
      "Goal: an internship",
      "Now: The other person just raised an objection. Write a SAY that answers it.",
    ]);
  });

  test("a close before the ask tells the model to write the one sentence that makes it", () => {
    const input: CueInput = {
      ...INPUT,
      turns: [said("them", 1, "Great to meet you, I have to run.")],
      trigger: "them_spoke",
      kind: "closing",
      askNow: true,
    };
    expect(cueSystem(input)).toBe(CUE_WRITE_SYSTEM);
    expect(cueUserMessage(input).split("\n").slice(0, 2)).toEqual([
      "Goal: an internship",
      "Now: The other person is wrapping up, and the wearer has not made the ask yet. Write one SAY, a single sentence that makes the ask now, in words the wearer has not used.",
    ]);
  });

  test("a line written while the turn is decided is the write-only request with no kind", () => {
    const input: CueInput = {
      ...INPUT,
      turns: [said("them", 1, "Why hire a student?")],
      trigger: "them_spoke",
      speculative: true,
    };
    expect(cueSystem(input)).toBe(CUE_WRITE_SYSTEM);
    expect(cueUserMessage(input).split("\n").slice(0, 2)).toEqual([
      "Goal: an internship",
      "Now: The other person just finished speaking. Write the line the wearer needs now.",
    ]);
  });

  test("lines to avoid on every request are labelled as such, not as a repeat just made", () => {
    const input: CueInput = {
      ...INPUT,
      turns: [said("them", 1, "Why hire a student?")],
      trigger: "them_spoke",
      kind: "objection",
      avoid: ["I build StudyLoop.", "Ask about the team."],
    };
    const block = (message: string) =>
      message.split("\n").filter((line) => line.endsWith(":") || line.startsWith("- I build"));
    expect(block(cueUserMessage(input))).toContain(
      "Your last cue repeated these. Suggest something else:",
    );
    expect(block(cueUserMessage({ ...input, avoidAll: true }))).toContain(
      "Do not repeat any of these, even in new words:",
    );
    expect(cueUserMessage({ ...input, avoidAll: true })).not.toContain("Your last cue repeated");
  });

  test("an early opening tells the model to hold the ask back, without the rule that makes it", () => {
    const input: CueInput = {
      ...INPUT,
      turns: [said("them", 1, "What did you want to discuss?")],
      trigger: "them_spoke",
      kind: "opening",
      early: true,
    };
    expect(cueSystem(input)).toBe(CUE_EARLY_SYSTEM);
    expect(CUE_WRITE_SYSTEM).toContain(
      "When they give the wearer an opening, the cue makes the ask",
    );
    expect(CUE_EARLY_SYSTEM).not.toContain("the cue makes the ask");
    expect(cueSystem({ ...input, early: undefined })).toBe(CUE_WRITE_SYSTEM);
    expect(cueUserMessage(input).split("\n").slice(0, 2)).toEqual([
      "Goal: an internship",
      "Now: Early in the conversation, the other person just invited the wearer to talk. Do not make the ask yet. If they named a problem or time pressure, write a SAY that acknowledges it first. Otherwise write a SAY that answers them with the brief's opener or a one-sentence reason for coming over.",
    ]);
  });

  test("the profile is cut to 1,500 characters", () => {
    const message = cueUserMessage({
      ...INPUT,
      wearer: { name: "Om", summary: "word ".repeat(600) },
    });
    const profile = message.split("\n")[5] ?? "";
    expect(profile.length).toBeLessThanOrEqual(1_500);
    expect(profile.endsWith("...")).toBe(true);
  });
});
