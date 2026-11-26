# Backchannel: a goal-driven conversation coach for Even G2

Say who is in front of you and what you want from them. Backchannel researches them, tells you how to approach them given who you are, coaches you through the conversation, and afterwards writes down what happened and what to do better next time.

This replaces the warm-intro product in `docs/spec-v1-warm-intros.md`. The earlier build plan is `docs/build-plan-v1.md`.

## The moment

You see Tim Cook across the room and you want an internship. You tap your glasses and say "Tim Cook from Apple, I want an internship." You do not take out your phone.

## What happens

### 1. Brief, before you walk over

The wearer says a person, a company, and a goal. The relay then does three things at once.

- It reads the wearer's own profile from Notion: skills, resume, projects. This is cached, so it costs nothing per request.
- It researches the person on the public web. Exa finds their LinkedIn profile and posts, interviews, and news. The X API returns their recent posts. Each source is optional. A missing one makes the brief thinner and never blocks it.
- It reads the wearer's playbook, a Notion page of lessons from earlier conversations.

Claude turns that into a brief written for this wearer and this goal. The lens shows progress while it works, then the brief as a few short pages.

| Page | Content |
| --- | --- |
| Who | One line on who they are. What they have said or done recently, each with its source. |
| Your angle | Why you, specifically. Each line ties something in your profile to something they care about. |
| Say this | An opener to say first, and the concrete ask to make. |
| Watch out | What to avoid, and any lesson from your playbook that applies. |

The brief states how much public material it found. A thin brief says so.

### 2. Live, during the conversation

The wearer taps to start. The glasses stream the microphone. Deepgram transcribes with speaker labels. After each thing the other person says, Claude decides whether a cue would help and, if so, writes one of at most two lines. A cue is a suggested reply, a question to ask, a fact from the brief, or a nudge back toward the goal. Silence is a valid answer. The lens shows the current cue and the last line heard.

A tap asks for a cue right now. A scroll flips back to the brief. A double tap ends the conversation.

### 3. Debrief, after you walk away

Claude reads the transcript against the goal and produces a debrief: the outcome, what went well, what to do differently, what each side committed to, and the next step. The lens shows a three-line recap and then a list of writes, each of which the wearer can switch off before a 5-second undo countdown.

| Write | Where | What |
| --- | --- | --- |
| Save the conversation | Notion, Conversations database | One page per conversation. Properties for person, company, goal, date, duration, and outcome. The debrief and the full transcript in the page body. |
| Update the person | Notion, People database | Their researched profile with sources, and a link to this conversation. Next time you meet them the brief starts from here. |
| Add lessons to the playbook | Notion, Playbook page | One or two dated lines, such as "Led with the project, not the resume. He asked a follow-up." The next brief reads them. |
| Hold the next step | Google Calendar | A hold when a time was agreed. |
| Draft the follow-up | Telegram to yourself, or Gmail draft | A follow-up message that cites what was said and what you promised. |
| Send yourself the recap | Telegram bot | The brief before and the debrief after, as messages in your own chat. |

The playbook is the part that makes this more than a transcript logger. Every conversation writes lessons, and every later brief reads them, so the coaching reflects how this wearer actually performs.

## Why G2

The glasses have no camera and no speaker and look like ordinary glasses. A phone in the hand ends the conversation the wearer is trying to have. A line of text at the edge of vision does not.

## How it differs from what exists

Even Hub already has live-hint apps (Conversate, SalesEye, IRIS, Aside, Hinty). They answer generically. Backchannel starts from a named person and a stated goal, grounds its advice in the wearer's own Notion profile and in research on that person, and writes the result back so that it improves.

## Hackathon fit

Track 04, AI Assistants and Work. Listed services used: Claude, Notion, Google Calendar and Gmail, Telegram. Supporting services: Deepgram for speech, Exa and the X API for public research.

| Criterion | Weight | How this scores |
| --- | --- | --- |
| Usefulness on G2 | 30% | The exact moment where a phone is rude and a glance is not. |
| Read and write | 25% | Reads Notion (profile, playbook, people), the public web, X, and live audio. Writes a Notion conversation page, a Notion person page, playbook lessons, a calendar hold, and a follow-up draft. |
| Technical execution | 20% | Parallel research with graceful degradation, streaming speech with speaker labels, low-latency cue generation, a flicker-free lens. |
| UX for display and voice | 15% | Short pages, one cue at a time, tap for a cue, a 5-second undo before anything is written or sent. |
| Business and safety | 10% | See below. |

## Safety

- The app listens to a person who has not agreed to it. It stores no audio. The transcript exists in memory during the conversation and is written to Notion only if the wearer leaves that write switched on in the debrief.
- Research uses only public pages and public posts.
- Nothing is written or sent without the preview and the 5-second undo.
- A cue never invents a fact about the wearer. Claims about the wearer come from the Notion profile.

## Known limits

- LinkedIn and X block direct scraping. Research goes through Exa's index and the official X API. A person with little public footprint gets a thin brief.
- The brief takes tens of seconds, not two. The lens shows progress.
- A cue arrives about two seconds after the other person stops speaking. Both numbers are estimates until measured with live keys.
- The simulator cannot use the phone camera. Badge scanning needs a real phone.

## Architecture

```text
G2 glasses and R1 ring
   | BLE
Even Hub plugin (apps/glasses)        Telegram Mini App (apps/miniapp)
   | HTTPS and WebSocket                 | HTTPS
Relay (apps/relay) -------------------------------------------------
   | ports, each with a fake and a live adapter
   +-- ProfilePort    Notion: wearer profile, playbook
   +-- ResearchPort   Exa: LinkedIn and web        SocialPort  X API: recent posts
   +-- LlmPort        Claude: intent, brief, cues, debrief
   +-- SttPort        Deepgram: streaming speech with speaker labels
   +-- CrmPort        Notion: conversations, people, playbook writes
   +-- CalendarPort   Google Calendar              TelegramPort  bot messages
```

## Data shapes

```ts
type Intent =
  | { kind: "BRIEF"; person: string; company: string; goal: string }
  | { kind: "FOLLOW_UP"; person: string; asks: string[] }
  | { kind: "UNKNOWN"; transcript: string };

type Brief = {
  id: string;
  person: { name: string; company: string; role?: string; headline: string };
  goal: string;
  hooks: Array<{ text: string; source: string }>;
  angle: string[];
  opener: string;
  ask: string;
  avoid: string[];
  lessons: string[];
  sources: Array<{ title: string; url: string }>;
  coverage: "rich" | "partial" | "thin";
};

type Cue = { id: string; kind: "say" | "ask" | "fact" | "steer"; text: string };

type Debrief = {
  conversationId: string;
  outcome: "achieved" | "progress" | "missed" | "unclear";
  recap: string;
  wentWell: string[];
  improve: string[];
  commitments: Array<{ owner: "me" | "them"; text: string }>;
  nextStep: string;
  lessons: string[];
};
```
