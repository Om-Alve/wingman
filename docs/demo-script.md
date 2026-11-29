# Demo script

A three-minute run that shows the whole loop: a brief, live coaching, a debrief, the Notion writes, and a second brief that has learned from the first conversation.

## Before you start

1. Fill `.env` at the repository root. The demo needs `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `OPENAI_COMPAT_BASE_URL`, `OPENAI_COMPAT_API_KEY`, `DEEPGRAM_API_KEY`, `EXA_API_KEY`, `NOTION_TOKEN`, `NOTION_PROFILE_PAGE_ID`, and the ids that `pnpm --filter @wingman/relay notion:bootstrap` prints.
2. Open three Notion pages side by side with the simulator: the Playbook page, the Conversations database, and your profile page.
3. Check that the Playbook has no lessons that would spoil the reveal, or note which ones are already there.
4. Run `pnpm demo`. Wait for the line that lists the live adapters. It must name `llm`, `cue`, `stt`, `profile`, `research`, and `crm`.
5. Have a second person ready to play the other side, or a recording of one. Two voices that sound different work best. See "Known limits" below.

## The run

| Time | What you do | What the audience sees |
| --- | --- | --- |
| 0:00 | Say what the product is in one sentence. Point at the profile page in Notion. | The wearer's real profile, which the coach reads. |
| 0:15 | Press Long Press in the simulator. Say "Satya Nadella from Microsoft, I want to pitch a developer tool for agents." Press Long Press Release. | The lens lists each source as it reports: your profile, your playbook, LinkedIn, recent posts, the web. |
| 0:25 | Wait. Scroll Down through the pages. | A brief that opens on who he is, what his company does, and what he believes, then his recent posts, an angle built from your profile, an opener, and an ask. The last page has no playbook lessons yet. Say so. |
| 0:50 | Click. Start the conversation with your partner. Open with the line on the lens. | `Listening - Satya Nadella`. After your partner speaks, their line appears, then usually a cue two to four seconds later. Not every line gets one: the model may decide none is needed, and cues are spaced at least four seconds apart. |
| 1:20 | Have your partner ask a hard question, such as why a large company would not build this itself. Answer it badly on purpose. | A cue that suggests a better answer. |
| 1:50 | Have your partner offer a next step. Promise something by a date. Double click twice to end. | `Wrapping up`, then the debrief: the outcome, what went well, what to do differently, what each side promised, and one or two lessons. |
| 2:15 | Click to open the save preview. Point out that each write can be switched off. Click Send and let the countdown run. | The 5-second undo, then `Saved`. |
| 2:25 | Switch to Notion. | A new conversation page with the debrief and the full transcript. A person page. Two new dated lines in the Playbook. |
| 2:40 | Back in the simulator, Long Press and say "Tim Cook from Apple, I want an internship." Release. Scroll to page four. | `From your playbook`, quoting a lesson from the conversation that just ended. |
| 2:55 | Close. | The coach changed its advice because of what happened two minutes ago. |

## What to say about safety

- No audio is stored.
- The relay keeps the transcript in memory during the conversation. It writes it to exactly one place, the Notion conversation page, and only when the wearer leaves that item switched on. Tests scan the relay's database and logs for transcript text.
- In a development build, such as the one `pnpm demo` runs, the plugin also prints the lens text to the browser console and the simulator writes it to a local log file under `apps/glasses/.sim/`. A packed build prints the screen name only. Say this if asked, and delete `.sim/` after a demo with real people.
- Nothing is written or sent without the preview and the 5-second undo.
- The cue prompt requires every claim about the wearer to come from the Notion profile. It mostly holds. In a ten-cue test the cue model made two small-talk claims the profile does not support, such as having enjoyed a keynote. Do not promise that it never happens.

## Known limits

- Speech recognition tells two speakers apart by voice. Two similar voices can be merged into one speaker, and then cues fire on the wearer's own lines. On glasses, the Even app tags each audio frame as the wearer or someone else, and the plugin forwards that tag to the relay, where it overrides the voice-based label. The simulator tags every frame as unknown, so this path has never run for real.
- A brief takes 8 to 13 seconds. Research finishes in under 2 seconds. The rest is the model writing.
- A cue arrives about 3 seconds after the other person stops: 0.6 seconds for their line to be recognised and 2.2 to 3.6 seconds more for the cue. Measured with synthetic voices and clean pauses, and in a scripted walk. A real room is slower.
- This script has never been run start to finish with two people speaking. The automated walk scripts the speech, and the real-audio test runs at the relay without the lens.
- X posts are not included. The adapter exists and has never run against the X API.

## If something goes wrong

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| The lens says `Offline. Reconnecting...` | The relay stopped. | Check the terminal that runs `pnpm demo`. Restart it. The plugin pairs again by itself. |
| A source shows `Unavailable` or `Timed out` | That service failed. | Carry on. The brief is written from the sources that answered. |
| No cue after your partner speaks | Their line was labelled as yours. A line that comes within four seconds of the last cue gets its cue when the four seconds are up. | Carry on. Cues come on their own and there is no gesture to ask for one; their next line is decided afresh. |
| `Too short to debrief` | The conversation had fewer than two turns. | Talk longer before ending. |
| The lens says `Listening` with no name | A click on the first screen started a conversation with no brief. | Double click twice to end it, then Long Press to speak. |
| The second brief shows no playbook lesson | The debrief produced no lessons, or the save was cancelled. | Check the Playbook page in Notion. |
