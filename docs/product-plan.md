# Product plan: from teleprompter to heads-up display

Written on Nov 26 after two rounds of discussion with Gemini 4 Neon, which read the spec, the plan, the measurements, and the code. Where it and the coordinator disagreed, both views are stated.

## The job

Help the wearer walk in with the right angle, stay on their goal without losing eye contact, and follow through on what was promised.

The brief and the playbook already serve that job. The live screen does not. It writes a sentence after the other person finishes, and the sentence arrives about three seconds later, when the wearer is already answering. Reading two lines of advice and two lines of captions costs the eye contact the product exists to protect.

## Three shifts

### A. Prepare before, not at the door

Today the wearer says a name and a goal out loud, near the person, and waits 8 to 13 seconds.

The wearer stages a person ahead of time by sending the bot or the Mini App a name, a company, and a goal. The relay writes the brief then and replies with one identity line ("Satya Nadella, Chairman and CEO at Microsoft") so a wrong match is caught early. The glasses home lists who is ready. A tap opens the brief with no wait and nothing spoken. Voice stays for an unplanned encounter.

### B. Live is a heads-up display

The brief also produces two new things.

- Three or four goal milestones in order, such as Hook, Proof, Ask, Next.
- Three hard questions the person is likely to ask. Each has an anchor of at most 45 characters taken from the wearer's profile, a full sentence, and a handful of trigger phrases.

The live lens has fixed slots, so the eye never hunts.

```text
LIVE - SATYA NADELLA 2m
[x] Hook   [>] Proof   [ ] Ask   [ ] Next

HARD Q
Ship in 2 wks vs 2 qtrs; show 40ms p95 proof

Q: Why not build this in-house?
Listening
Tap words  Scroll brief  2xTap end
```

- When a trigger phrase appears in the transcript as it is being spoken, the prepared anchor shows at once. Matching is plain text matching on the relay and ignores speaker labels, so it survives the voice-separation errors.
- Otherwise the fast model writes an anchor after the turn. An anchor is still useful three seconds late. A sentence is not.
- A tap asks for full words to say. This is the measured 1.3 to 1.8 second path.
- The model advances milestones, and only when it is sure. A missed tick costs nothing. A wrong tick on Ask removes the reminder to ask.
- No captions of the other person. One word, `Listening`, shows the microphone is alive.

Gemini's guess is that a real question matches a predicted one 20 to 35 percent of the time in open conversation and 40 to 50 percent in a pitch. Nobody has measured it. The feature takes no lens space when it misses, so a low hit rate does not sink it.

### C. After is follow-through on the phone

The lens shows a two-line outcome and one confirm with the 5-second undo. Everything else moves to the phone: the debrief, a follow-up draft that cites what was promised, and the commitments with their dates, as one Telegram message, with the Mini App as the place to read it when no bot is configured.

Saving the word-for-word transcript becomes off by default. The debrief, the commitments, and the lessons are saved. The transcript is saved only when the wearer turns it on.

## Units

| Order | Unit | Hours of agent work | Needs |
| --- | --- | --- | --- |
| 1 | B. Milestones, predicted questions, trigger matching, anchors, tap for words, the new live layout. One cross-package unit. | 4 to 5 | Nothing. |
| 2 | A. Staging endpoint, bot text handler, a Prepare form in the Mini App, ready list on the glasses home. | 4 | Works locally through the Mini App. The bot path needs the bot token and a deployed relay. |
| 3 | C. Two-line outcome on the lens, follow-up draft, one phone message, transcript off by default. | 4 | The Telegram message needs the bot token. |
| 4 | Two people run the demo by voice, five times. Tune from what breaks. | People, not agents | A second person. |

If only one day is available, unit 1 is the one to build. The loop already runs. The live screen is the one place where the product currently breaks.

## What is cut

- Captions of the other person on the live lens.
- The multi-page debrief and its checkboxes on the lens.
- The X source from the researching screen until it has run against the X API.
- `Scan badge` from the home menu until it has run on a phone.
- The spoken follow-up command and the Gmail draft stub, replaced by the follow-up draft in unit 3.

Not building: recurring reminders, a playbook editor (Notion already is one), an off-the-record gesture (the gestures are full, and double tap ends listening), Gmail or Calendar sign-in, X, voice-based speaker separation.

## Where the two views differ

| Question | Gemini | Coordinator |
| --- | --- | --- |
| How to stage a person | Telegram only. Three inputs is a day of glue. | One endpoint with two thin callers, the bot and a Mini App form. The Mini App path can be tried today without a bot token or a deployed relay. |
| Badge scanning | Cut it. Taking out a phone to scan breaks the point of the glasses. | Hide it, keep the code. It is the only silent start for an unplanned person, and it costs nothing to leave. |

## The demo moment

In the first conversation the wearer makes one visible mistake, such as answering a hard question with enthusiasm and no evidence. The debrief names it and writes one rule to the playbook. A minute later the second brief does more than quote the rule on page four. Its opener is different because of it. That is the moment to build the three minutes around.

## Risks an honest product names

- **Consent.** The app sends another person's voice to a speech service. In places that require every party's consent to record, that is a legal problem whether or not audio is stored. Transcript saving off by default, a clear statement of what is processed, and a prepare-only mode that never opens the microphone are the minimum. This is not legal advice.
- **Wrong person.** A common name can match a stranger. The identity line at staging is the guard.
- **Invented facts.** The cue model made two unsupported small-talk claims in ten cues. Anchors drawn from prepared answers reduce what the model writes live.
- **The glance.** Looking at green text mid-sentence reads as evasive. Fewer, shorter cues are the mitigation, and nobody has tested it with two people.

## Cheapest test before building unit 1

Two people sit across a table. A third types cues into a large-font window placed just below the partner's chin, with a 2.5 second delay. Run the same three-minute pitch twice, once with 40-character anchors and once with 100-character sentences. Count the times the speaker looks down and the pauses longer than two seconds, and ask the partner which run felt natural. Fifteen minutes, no code.

## Owner direction, later on Nov 26

After trying the product, the owner said two things. Live coaching could not tell the speakers apart and repeated itself. And the target is the experience in Cluely's launch video.

That video is a 99-second staged film. Its overlay moves through visible states: a `Listening...` bar with the words being heard, `Analyzing` when a question lands, a `Suggestion` card with the exact line to say, a green `Continue conversation` when it worked, red `Critical Error` and `Need to Recover` cards when it did not, and context cards pulled in at the right moment (a profile of the person, their work to reference, a calendar when a date is proposed). The viewer reads the line on screen and then hears it said.

This changes shift B. The default is a full line to say, not a 45-character anchor. Gemini argued for anchors and the coordinator agreed. The owner wants the words. What stays from shift B is everything that makes the words arrive sooner and at the right moments.

| From the film | What it means here |
| --- | --- |
| The suggestion appears as the question ends | Start writing while the question is still being spoken, show `ANALYZING` at once, and stream the line onto the lens as it is written. Prepared answers to predicted questions appear with no model call. Measured today: about three seconds from the end of the question. |
| Suggestions come at questions and bad moments, not after every sentence | Trigger on a question to the wearer, an objection, an opening for the ask, and a conversation going wrong. Stay quiet otherwise. |
| States are visible | `LISTENING`, `ANALYZING`, `SUGGESTION`, then `GOING WELL` or `RECOVER`. |
| Context cards arrive when relevant | The person's profile card at the start, a `REFERENCE` card when their own work comes up, and the wearer's free slots when a time is proposed. |
| It knows who is speaking | The film's product hears the microphone and the computer's audio separately. Glasses have one microphone. Unit L2 decides the speaker from content, and the Even app's speaker tag should settle it on hardware. |

One thing is not copied. In the film the assistant feeds its user lies about his age and his job. Backchannel's suggestions stay inside what the wearer's profile supports, unless the owner decides otherwise.

The gym (unit E1) measures this directly with an answer rate: of the questions and objections put to the wearer, the share that got a sayable, grounded answer in time.

## Owner direction, Nov 27

The owner removed the badge scan, the Telegram bot, and the Mini App: "You can remove scan badge and all the telegram features. We don't really need them. The main thing about this is the sidekick which gives you cues in real time." Shift A's staging through the bot or a Mini App form and shift C's Telegram message no longer have a place to run. Notion is the record of every talk, and the glasses pair with a code from the relay's pair command. `docs/build-plan.md` lists what was removed.
