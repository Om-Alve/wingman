# Wingman: a goal-driven conversation coach for Even G2

Say who is in front of you and what you want from them. Wingman researches them, tells you how to approach them given who you are, coaches you through the conversation, and afterwards writes down what happened and what to do better next time.

## The moment

You see Tim Cook across the room and you want an internship. You press and hold on your glasses and say "Tim Cook from Apple, I want an internship." You do not take out your phone.

## What happens

### 0. The resting screen

The lens rests with two actions and nothing to choose. A hold speaks an instruction: a person, a company, and a goal. A tap starts live coaching at once, with no brief. A double tap exits.

The body shows only what is worth a glance, as plain lines: the next meeting when there is one, then what is waiting, in this order: briefs that are ready (the two newest), a brief to prepare for the next meeting, a debrief left unsaved, and the count of recent talks. With nothing waiting the body is empty. A scroll down puts a cursor on the first waiting line. With the cursor on a line a tap opens that line, and a scroll up from the first line takes the cursor away again.

### 1. Brief, before you walk over

The wearer says a person, a company, and a goal. The relay then does three things at once.

- It reads the wearer's own profile from Notion: skills, resume, projects. This is cached, so it costs nothing per request.
- It researches the person on the public web. Exa finds their LinkedIn profile and posts, interviews, and news. The X API returns their recent posts. Each source is optional. A missing one makes the brief thinner and never blocks it.
- It reads the wearer's playbook, a Notion page of lessons from earlier conversations.

Claude turns that into a brief written for this wearer and this goal. The lens shows progress while it works, then the brief as a few short pages.

| Page | Content |
| --- | --- |
| Who | One line on who they are and one on what their company does. The goal. What they believe. |
| Recent | What they have said or done recently, and the wearer's own record of them. Left out when there is neither. |
| Your angle | Why you, specifically. Each line ties something in your profile to something they care about. |
| Say this | An opener to say first, and the concrete ask to make. |
| Watch out | What to avoid, and any lesson from your playbook that applies. |

The brief states how much public material it found. A thin brief says so.

### 2. Live, during the conversation

The wearer taps to start. The glasses stream the microphone. Deepgram transcribes with speaker labels. After each thing the other person says, Claude decides whether a cue would help and, if so, writes one of at most two lines. A cue is a suggested reply, a question to ask, a fact from the brief, or a nudge back toward the goal. Silence is a valid answer. The lens shows the current cue and the last line heard.

Cues come on their own or not at all: the wearer never asks for one, and a tap does nothing. A scroll flips back to the brief. A double tap ends the conversation.

### 3. Debrief, after you walk away

Claude reads the transcript against the goal and produces a debrief: the outcome, what went well, what to do differently, what each side committed to, and the next step. The lens shows a three-line recap and then a list of writes, each of which the wearer can switch off before a 5-second undo countdown.

| Write | Where | What |
| --- | --- | --- |
| Save the conversation | Notion, Conversations database | One page per conversation. Properties for person, company, goal, date, duration, and outcome. The debrief and the full transcript in the page body. |
| Update the person | Notion, People database | Their company, headline, LinkedIn, the date last met, a dated note, and a dated link to this conversation in the page body. Role and Email are columns the wearer fills in by hand. |
| Add lessons to the playbook | Notion, Playbook page | One or two dated lines, such as "Led with the project, not the resume. He asked a follow-up." The next brief reads them. |
| Telegram: send debrief | Telegram, the wearer's own chat | One plain-text message: the outcome, the recap, what went well, what to do differently, the next step, what the wearer promised, and what the other person promised. No transcript and no playbook lessons. Offered once the wearer connects Telegram from the phone page. It goes only to the chat that wearer connected. |

The playbook is the part that makes this more than a transcript logger. Every conversation writes lessons, and every later brief reads them, so the coaching reflects how this wearer actually performs.

## Why G2

The glasses have no camera and no speaker and look like ordinary glasses. A phone in the hand ends the conversation the wearer is trying to have. A line of text at the edge of vision does not.

## How it differs from what exists

Even Hub already has live-hint apps (Conversate, SalesEye, IRIS, Aside, Hinty). They answer generically. Wingman starts from a named person and a stated goal, grounds its advice in the wearer's own Notion profile and in research on that person, and writes the result back so that it improves.

## Hackathon fit

Track 04, AI Assistants and Work. Listed services used: Claude, Notion. Supporting services: Deepgram for speech, Exa and the X API for public research.

| Criterion | Weight | How this scores |
| --- | --- | --- |
| Usefulness on G2 | 30% | The exact moment where a phone is rude and a glance is not. |
| Read and write | 25% | Reads Notion (profile, playbook, people), the public web, X, and live audio. Writes a Notion conversation page, a Notion person page that links each conversation, and playbook lessons. |
| Technical execution | 20% | Parallel research with graceful degradation, streaming speech with speaker labels, low-latency cue generation, a flicker-free lens. |
| UX for display and voice | 15% | Short pages, one cue at a time that arrives without being asked for, a 5-second undo before anything is written or sent. |
| Business and safety | 10% | See below. |

## Safety

- The app listens to a person who has not agreed to it. It stores no audio. A relay with a voiceprint model holds the last minute of sound in memory while a conversation runs, to tell the wearer's voice from the other person's, and keeps the wearer's voice in memory as numbers; it keeps nothing of the other person's voice. The transcript exists in memory during the conversation and is written to Notion only if the wearer leaves that write switched on in the debrief. The transcript never goes to Telegram. The Telegram message, when its write is left on, puts the recap and follow-ups on Telegram's servers, in the chat that wearer connected. The relay stores each wearer's Telegram chat id and nothing else about their Telegram account.
- Research uses only public pages and public posts.
- Nothing is written or sent without the preview and the 5-second undo.
- A cue never invents a fact about the wearer. Claims about the wearer come from the Notion profile.

## Known limits

- LinkedIn and X block direct scraping. Research goes through Exa's index and the official X API. A person with little public footprint gets a thin brief.
- The brief takes tens of seconds, not two. The lens shows progress.
- A cue arrives about two seconds after the other person stops speaking. Both numbers are estimates until measured with live keys.

## Architecture

```text
G2 glasses and R1 ring
   | BLE
Even Hub plugin (apps/glasses): the lens, and a phone page to sign up, type a profile, connect Notion and Telegram
   | HTTPS and WebSocket
Relay (apps/relay), one hosted relay for every wearer, each with a daily allowance
   | ports, each with a fake and a live adapter
   +-- ProfilePort    the wearer's own Notion, or the profile they typed: profile, playbook
   +-- ResearchPort   Exa: LinkedIn and web        SocialPort  X API: recent posts
   +-- LlmPort        Claude: intent, brief, cues, debrief
   +-- SttPort        Deepgram: streaming speech with speaker labels
   +-- CrmPort        the wearer's own Notion: conversations, people, playbook writes
   +-- CalendarPort   fake: the next meeting the home screen offers to brief
   +-- TelegramPort   Bot API: the optional debrief message to the chat each wearer connected
```

## Data shapes

```ts
type Intent =
  | { kind: "BRIEF"; person: string; company: string; goal: string }
  | { kind: "UNKNOWN"; transcript: string };

type Brief = {
  id: string;
  person: { name: string; company: string; role?: string; headline: string; companyLine?: string };
  goal: string;
  hooks: Array<{ text: string; source: string }>;
  beliefs?: string[];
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
