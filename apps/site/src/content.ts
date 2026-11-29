/**
 * The facts and links the page states, in one place. Every fact here is from the project's
 * README, spec.md or docs/demo-script.md; do not add to them.
 */
const REPO = "https://github.com/Om-Alve/wingman";
const doc = (path: string) => `${REPO}/blob/main/${path}`;

export const site = {
  name: "Wingman",
  repo: REPO,
} as const;

export const content = {
  name: site.name,
  tagline: "A conversation coach on your glasses",
  summary:
    "Say who is in front of you and what you want from them, and Wingman researches them, briefs you on the lens, cues you while you talk and writes down what to do better next time.",
  /** The hero's sentence: the summary, a little shorter. */
  heroSummary:
    "Say who you are meeting and what you want, and Wingman briefs you on your Even G2, cues you while you talk and learns from every conversation.",

  links: {
    repo: REPO,
    readme: `${REPO}#readme`,
    spec: doc("spec.md"),
    demoScript: doc("docs/demo-script.md"),
    phoneSetup: doc("docs/phone-setup.md"),
    hosting: doc("docs/hosting.md"),
  },

  nav: [
    { href: "#demo", label: "Demo" },
    { href: "#how", label: "How it works" },
    { href: "#proof", label: "Proof" },
    { href: "#safety", label: "Safety" },
    { href: "#run", label: "Run it" },
  ],

  /** The steps of a conversation, as the README and the demo script tell them. */
  steps: [
    {
      title: "Say who and what you want",
      body: "Hold the ring and say a person, a company and a goal, and the lens lists each source as it reports: your profile, your playbook, LinkedIn, recent posts and the web.",
    },
    {
      title: "Read the brief",
      body: "The brief opens on who they are and what they believe, then gives you an angle built from your profile, an opener and an ask.",
    },
    {
      title: "Get cues while you talk",
      body: "After the other person speaks, a short cue may appear a few seconds later, and cues are spaced at least four seconds apart.",
    },
    {
      title: "Read the debrief",
      body: "When you end the conversation, the debrief gives the outcome, what went well, what to do differently and what each side promised.",
    },
    {
      title: "Save it so the next brief learns",
      body: "A preview shows each Notion write, with a 5-second undo, and the lessons it adds to your playbook are read by the next brief.",
    },
  ],
} as const;
