# UI principles for the lens and the phone

Researched 2026-11-29 from the Even Hub store API and Even's developer docs, then checked against
every screen this plugin draws. The evidence is the store's own lens screenshots: 27 plugins'
detail pages, 134 screenshots at 576x288, of which these 20 were studied closely: Hinty, Sayvi,
Conversate Plus, Conversate ++, Echo, IRIS, Thought Partner, InnoCaption Live, VoiceInk,
Sensemaker, Hiking HUD, Navigaze, Weather, Books, Messages, Notes, ER Kitchen, OcuClaw, Reddit
Feed, and Live News. Even's own guidance is `hub.evenrealities.com/docs/build/display`,
`/docs/build/design-guidelines`, and the reviewer rubric in `/docs/ship/app-submission`.

The real lens font is proportional and mixed case. Our `text.ts` budgets 56 characters a line
because capitals are wider: the simulator wraps mixed case at 66 characters and capitals at 56.

## A. The lens

**L1. One thing is the brightest thing.** What the wearer must read or say is the only
full-brightness text; labels around it recede.
- Hinty's hint screen: the question as a small title ("[Test] Team experience?"), one bordered
  box holding "3 years, team of 6, CRM on time", and nothing else.
- IRIS's answer screen: a small "answer" label and one line, "The revised outline, by Friday."
- Hiking HUD: "Real danger fills the screen with one clear instruction"; the rest of the time the
  middle of the lens stays clear. Navigaze does the same for driving.
- Even's display docs give per-box text brightness, 0 to 4, with the example "Dim secondary text,
  full-brightness heading".

**L2. State is shown once, small, in a fixed place, and only when it changes what to do.**
- Conversate Plus's lens is black except a bottom-left "- ready" or "rec 00:00:07".
- Conversate ++ shows only "Tap to listen" and the time on the bottom line.
- InnoCaption and VoiceInk caption screens carry the captions and no state label at all.

**L3. Text being read does not move; the lens changes only for news.**
- Sayvi keeps its suggestions in one bordered box at the bottom while the transcript scrolls above
  it. InnoCaption appends lines rather than rewriting the screen.
- Even's docs: `textContainerUpgrade` is flicker-free, a rebuild flickers. Every write is a round
  trip to the glasses, so a write that is already stale delays the one that matters.

**L4. Whole lines or nothing.** Long content is paginated or left out, never cut mid-sentence.
- Books paginates the text edge to edge with "1/26"; Notes paginates long notes; Weather and Hiking
  HUD number their pages ("2 / 8").
- Hinty shows the short form (3 to 8 words) and puts the full answer one scroll away.
- The counter-examples are browse lists: Reddit Feed and Live News end headlines with "...", which
  is fine for choosing a post and wrong for a line someone is about to say.

**L5. A hint names at most three gestures, verb-plus-result, in the same words everywhere.
Gestures are taught before the activity, not during it.**
- Hinty: "Tap: sample hint · Double tap: exit", then "Tap: repeat · Down: full · Hold: hide".
- Thought Partner keeps one hint on every menu: "Scroll • Click: Enter • Double-Click: Back".
- InnoCaption teaches its three gestures in a table on the start screen; its caption screens have
  no hint. Sayvi's live screens have no hint either. VoiceInk's start screen says "Tap to record /
  Double-tap to pause / stop".

**L6. Double tap means back, and on the root page it exits through the system dialog.** Even's
reviewers reject an app whose root double tap does anything else. Every plugin above uses double
tap for back or exit.

**L7. Sentence case for titles and labels; capitals only for a short section tag.** Hinty, IRIS,
Books, Weather, Navigaze, and Messages title in sentence or lower case. Thought Partner and Echo use
capitals for menus of one or two words. On this lens capitals also cost about 15% of every line.
Wingman uses none: every title and section label is sentence case (decided 2026-11-29).

**L8. Every gesture gets a visible response, and a first run explains itself on the glasses.**
Even's rubric: "Every gesture has a visible response", and when setup is needed "on-glasses
message explains what to do. Never a black screen." Hinty's unpaired screen shows its code, says
where to type it, and offers "Tap: sample hint" so the controls can be tried before pairing.
InnoCaption shows its sign-in code on the lens.

## B. The phone

The store only has lens screenshots, so the phone evidence is the listings and Even's rubric.

**P1. The glasses work alone; the phone is for setup, typing, and records.** Even's reviewers lock
the phone and require "the core flow runs end-to-end on glasses + ring input alone". Books, Notes,
and ER Kitchen use the phone to search, upload, and edit; Live News says "Glasses work standalone".

**P2. The phone says the one state that matters, in words, at the top.** Whether anything the
wearer does will reach the service: connected, connecting, offline, not set up.

**P3. Setup is one short form, remembered, and a sample comes before it.** Hinty: "Not paired
yet? Tap on the code screen to see a sample hint and try the controls." Even's rubric: "Setup is
remembered across launches". Once done, setup gets out of the way.

**P4. A copy of the lens on the phone looks like the lens.** Even's rubric requires store
screenshots to match what the glasses render; G2 Component Gallery and Visionote preview on the
phone exactly what the glasses will show.

## C. Audit of our screens

What the wearer sees, what they must remember or decide, and which principle or owner rule each
problem breaks. "Fixed" names the commit on this branch; "Open" is a recommendation below;
"Decided" is one of the owner's three decisions of 2026-11-29, done in the change that followed
this audit: no tap for a cue, sentence case, and double tap on the debrief means back.

### Pairing and first run

- Lens: "Not paired. / Open Wingman on your phone / and enter your pairing code." with an empty
  hint. A tap did nothing; only double tap worked, and nothing said so. Breaks L8 and L5, and the
  copy named the product. **Fixed** in 24106bb: it says where to pair, offers a sample with a tap,
  and the hint reads "Tap sample  2xTap exit". The sample is the fixture conversation the dev
  build already plays for `?relay=fixture`.
- Phone: the pairing form sat at the bottom under a lens dump, both fields and a disabled Unpair in
  every state, with no word on where the code comes from. Breaks P2, P3. **Fixed** in dfe7932.

### Home

- **A menu on the screen the wearer rests on.** It was "Next (8m): Alex Chen - Sequoia", "Last:
  Elena - Progress", then the menu "> Brief Alex / Speak / Coach me now / Recent talks (3)", with
  the hint "Tap choose  Hold speak  2xTap exit", and with no meeting the first line read "Say who
  you are about to meet and what you want." The cursor was always on something, so every tap chose
  something; "Speak" did what a hold already did; and the "Last:" line repeated what "Recent
  talks" covers. Breaks L2 and L5. **Decided** 2026-11-29, by the owner: a resting screen with two
  actions and nothing to choose. A hold speaks an instruction, a tap starts a conversation with no
  brief, and a double tap exits. "Speak", "Coach me now", the "Last:" line, and the line shown
  with no meeting are gone.
- **What it shows now.** The meeting line when there is a meeting, then what waits, as plain lines
  with no cursor: "Ready: Tim Cook" (the two newest), "Brief Alex", "Unsaved debrief", "Recent
  talks (3)". With nothing waiting the body is empty and the hint is "Hold speak  Tap live  2xTap
  exit". No line tells a first-time wearer what to do: the hint names both actions (L2, L5).
- **Reaching a line.** A scroll down puts the cursor on the first waiting line, and the hint
  becomes "Tap open  Scroll up to return  2xTap exit". A scroll up from the first line takes the
  cursor away. The cursor holds the line it is on, not a position, so a brief that becomes ready
  or a debrief that is saved never moves it onto another line; when its own line goes, the lens is
  back at rest.
- **The third place in the hint.** With lines waiting, hold, tap, scroll, and double tap are four
  gestures and L5 allows three. The hint at rest is then "Hold speak  Tap live  Scroll choose":
  scroll is the only one the wearer cannot guess, and double tap is back or exit on every screen
  (L6) and is named again once the cursor is on a line.
- The meeting line was body text in capitals, "NEXT (8m): ALEX CHEN - SEQUOIA" (L7). **Decided**:
  sentence case, with the name and the company as they are written.
- A debrief the wearer went back from without saving waits as "Unsaved debrief", just above
  "Recent talks", until it is saved (see Debrief).
- "Speak" did not say what speaking does, and "Hold speak" taught a second way to do the same
  thing. **Resolved** by the decision above: there is one way, the hold. Hold is still the gesture
  the OS claims for its menu after a tap (Even device docs), so it is the least reliable one, and
  the lens now has no other way to speak. The way round it is the phone: a sentence typed there
  becomes a "Ready:" line that a scroll and a tap open. **Open**: try the hold on real glasses.
- **Open**: nothing on the lens says what to say after a hold. The listening screen's "Speak now"
  could say it there, at the moment it is needed, instead of on the resting screen.

### Speaking a command

- "Listening", "Speak now", "Tap stop  2xTap cancel"; then "Thinking" with the transcript. Clear
  and short. No change but the case of the titles.

### Brief loading

- "Researching" with "Your profile: done", "LinkedIn: ...", "Writing brief: ...". The "..." marks a
  step in progress but reads like a cut line (owner rule). **Open**: show steps in progress with
  no marker, and only done steps with their detail.

### Brief pages (not changed here: another change restructures them)

- Titles are the person's name in capitals with "1/4"; the first page opens with the headline and
  goal, then hooks cut with "..." ("surface (TOKEN2049 talk, Sep 19)..."). Breaks L4 and the
  owner's "orient first" rule; the restructure in flight adds person and company lines, beliefs,
  a recent page, and whole lines. Hint "Tap live  Scroll pages  Hold speak  2xTap back" names four
  gestures (L5); "Hold speak" again duplicates Home.
- The capitals break L7. **Decided**: the title is the name and the company as they are written,
  "Elena Volkova - TonX 1/5", and the section labels are sentence case: "Beliefs", "Recent", "Your
  angle", "Open with", "Ask", "Avoid", "From your playbook".

### Live conversation

- **Status in the body.** Every live screen opened with "Listening..." under a title that already
  said LISTENING or the cue kind, and each turn swapped the card for "Thinking about:" and the words
  the wearer had just heard, for about a second, before the cue replaced it again. Breaks L2, L3.
  **Fixed** in 97a241f: the bar shows only the words being heard, and while a turn is analyzed only
  the title changes.
- **Said cue.** A cue the wearer read out became "GOOD - KEEP GOING / Said. Listen for their
  answer." for 3 s, while the other person answers. Breaks L2 and "reduce cognitive load".
  **Fixed** in 722e606: the cue leaves the lens and the next step returns.
- **Hint.** "Tap words now  Scroll brief  2xTap end" did not say what a tap gets; "cue" appeared
  in notices though the wearer never sees the word; a tap that got nothing said "No cue" or "No
  line for that" depending on why. Breaks L5. **Fixed** in ccdfa4d, which named the tap "Tap for
  a line".
- **Tap for a cue.** A tap asked the relay for another line and put "ANALYZING..." over the card
  until it came. The owner's rule is that the wearer never asks. **Decided**: a tap during a
  conversation does nothing, `cue_request` is gone from the protocol, and the hint is "Scroll
  brief  2xTap end", or "2xTap end" when there is no brief to scroll to.
- **Hearing bar.** Long turns showed "Hearing: ...and who is it really for", a line that opens cut
  off. **Fixed** in a378d78: newest whole words, no marker.
- **Brightness.** Title, body, and hint were all full brightness, so "SAY THIS" in capitals and a
  line of gesture names competed with a 3 to 5 word cue. Breaks L1. **Fixed** in 1da2458 (title
  3, hint 2; untried on real glasses).
- **Capitals.** Every title was in capitals: "SAY THIS", "RECOVER - SAY THIS", "LISTENING - TIM
  COOK", "ANALYZING...". Breaks L7. **Decided**: sentence case, "Say this", "Ask this", "Use this",
  "Steer", "Recover - say this", "Listening - Tim Cook", "Analyzing...", with "(earlier)" as before.
- **Timing.** Every rendered page was written to the lens in order. Words heard change the body
  several times a second, so on a slow link a backlog could delay the cue. **Fixed** in 7188707:
  a page still queued when a newer one comes is skipped.
- **Re: line.** Under every cue, "Re: " and the other person's line, cut with "..." whenever it is
  longer than 52 characters, which most turns are. It is a second thing to read under a line that
  is already about what they just said. Breaks L1, L4, and the no-ellipsis rule. **Open**: drop
  it, or keep it only for an "(earlier)" cue and then only when it fits whole. Not done here
  because `sim:live` and `sim:loop` use the Re: line to tie each cue to the turn it answers; they
  need another source first (see the relay recommendation).
- **Thinking mark.** " ~" after the cue title means a newer turn is being analyzed. Nobody can
  learn that from the lens. **Open**: drop it; the card changing when the next cue lands is the
  news.
- **Idle card.** With no cue, the card shows "Open with: ..." or "Your ask: ..." in two or three
  full lines, the longest text the wearer sees mid-conversation. The owner's 3 to 5 word rule
  applies to cues only, but this is read in the same glance. **Open**: a short form of the opener
  and ask in the brief (relay, brief schema).
- **Ending.** After the second double tap the title still says "Listening - <name>" while the bar
  says "Ending...". **Open**: title "Ending", or go straight to "Wrapping up".
- **Brief view mid-conversation.** Title "Live - <name> 3m", hint "Scroll up to return  2xTap
  end", and a new cue says "New line - scroll up". Fine.

### Debrief, save, countdown

- Debrief pages: "Debrief - progress 1/4", recap cut to 4 lines with "...", "Next:" cut to 3, and
  bullets cut to the lines left. Breaks L4. **Open**: the debrief has no length limits on its
  recap or next step (`DEBRIEF_LIMITS`), so the fix is a limit at the source plus whole-item
  stacking on the lens; the whole-line helper the brief restructure adds should serve both.
- Hint "Tap save  Scroll more  2xTap discard": double tap discarded here (armed, "2xTap again to
  discard") but means back everywhere else. Breaks L6. **Decided**: the hint is "Tap save  Scroll
  more  2xTap back", and one double tap goes back home and discards nothing. Recent talks lists
  only saved talks and opens none, so the debrief waits at home instead, as an "Unsaved debrief"
  line. Home comes back at rest, so the next tap starts a conversation and does not reopen what
  the wearer just left; a scroll to the line and a tap reopen it. The line goes when the debrief
  is saved. The lens keeps one: going back from a newer debrief replaces it, and only then is the
  relay told to discard the older plan.
- Preview "Tap select  Hold 2s send  2xTap cancel" relies on hold, which the OS may claim; the
  "Send (5s undo)" row covers it. Countdown said "ANY INPUT = CANCEL" in capitals. **Fixed** in
  ccdfa4d ("Touch to cancel").

### Recent talks

- A list with a "> " cursor that tap does nothing on. A cursor promises a choice (L8). **Open**:
  scroll the list with no cursor, or open the talk's recap on tap.

### Errors and offline

- Offline replaces every hint with "Offline. Reconnecting..." and actions that need the relay say
  "Offline". Clear. Relay errors arrive as raw messages in the hint line, cut at 56 characters.
  **Open**: map error codes to short wording on the lens and keep the detail on the phone.

### Phone page

- Status said "On the lens." after every redraw; the link state was a second line inside the
  brief panel. The lens copy was "[title] ... [body] ... [hint] ...". Breaks P2, P4. **Fixed** in
  dfe7932: one status line in words, and a 2:1 lens copy with the title and hint dimmer.
- During a conversation the phone shows the lens copy and nothing else. That is right for P1; no
  transcript on the phone, since it would put the other person's words on a second screen.

## D. Recommendations not done here

Relay and shared:
1. Send the turn a cue answers with the cue (an id of the heard turn), so the simulator walks can
   attribute cues without reading a "Re:" line off the lens. Then drop the Re: line.
2. Give the debrief limits that fit its page: recap to 4 lines (about 220 characters) and next
   step to 3, in `DEBRIEF_LIMITS`, enforced like `IF_ASKED_LIMITS`.
3. A 3 to 5 word form of the opener and the ask in the brief, for the idle card (after the brief
   restructure lands).
4. Delete `cue_request` from the protocol and the relay's side of it (`requestCue` and its
   tests): the plugin no longer sends it. **Done** 2026-11-29: the relay asks for a cue only
   when a turn that may be the other person's ends.
5. Tell the lens which debriefs can still be saved. The relay drops a pending debrief after 30
   minutes and resends only one that never arrived, so an "Unsaved debrief" older than that fails
   when saved, and one left on the lens is lost when the plugin restarts.

Product decisions for the owner:
6. Whether tap on a card should ask for another line. **Decided** 2026-11-29: no. A tap during a
   conversation does nothing.
7. Whether the cue titles should be sentence case ("Say this"), per L7. **Decided** 2026-11-29:
   yes, for every title and section label on the lens.
8. The brightness levels 3 and 2 need a look on real glasses, in daylight.
