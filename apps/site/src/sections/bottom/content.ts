// Facts and links for the bottom of the page, each from README.md or docs/demo-script.md.

const repo = "https://github.com/Om-Alve/wingman";
const blob = `${repo}/blob/main`;

export const bottom = {
  name: "Wingman",
  summary:
    "A conversation coach for the Even Realities G2 that briefs you before a conversation, cues you during it and learns from the debrief.",
  links: {
    repo,
    phoneSetup: `${blob}/docs/phone-setup.md`,
    hosting: `${blob}/docs/hosting.md`,
    demoScript: `${blob}/docs/demo-script.md`,
    spec: `${blob}/spec.md`,
  },
  proof: {
    brief: {
      value: "8-13",
      unit: "s",
      label:
        "A brief takes 8 to 13 seconds, and research finishes in under 2 of those while the model writes the rest.",
    },
    cue: {
      value: "~3",
      unit: "s",
      label:
        "A cue arrives about 3 seconds after the other person stops, with 0.6 of that spent recognising their line.",
    },
    spacing: {
      value: "4",
      unit: "s",
      label:
        "A line that comes within four seconds of the last cue waits until those seconds are up.",
    },
    undo: {
      value: "5",
      unit: "s",
      label: "Every save to Notion shows a preview first, with five seconds to undo it.",
    },
  },
  limits: [
    "The cue timing was measured with synthetic voices and clean pauses, so a real room is slower.",
    "The demo has never been run start to finish with two people speaking.",
    "In a ten-cue test the cue model made two small-talk claims the wearer's profile does not support.",
  ],
  safety: [
    {
      title: "No audio is stored",
      body: "The relay hears the conversation to transcribe it and keeps none of the sound.",
    },
    {
      title: "The transcript lives in memory and goes to one place",
      body: "It is written only to the Notion conversation page, and only when the wearer leaves that item switched on.",
    },
    {
      title: "Nothing is written or sent without a preview",
      body: "Every save shows what it will write first, with five seconds to undo it.",
    },
  ],
  safetyNote:
    "Cues must ground every claim about the wearer in their Notion profile, and that mostly holds, so read a cue before you say it.",
  quickstart: ["pnpm install", "pnpm demo   # the relay, the plugin and the simulator, paired"],
  sayLine:
    'In the simulator, hold Long Press and say a person, a company and a goal, such as "Tim Cook from Apple, I want an internship", then release.',
  keysNote:
    "Each key left out of .env runs a fake instead, so it starts with none and a real brief needs Anthropic, Exa and Notion.",
} as const;
