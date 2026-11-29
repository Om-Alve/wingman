# Wingman build plan, version 2

The product changed on Nov 26 from warm intros to a goal-driven conversation coach. `spec.md` describes it. This plan turns it into commits on top of what exists. The first plan, for the earlier warm-intro product, was removed from the repository; its design decisions still hold unless this file says otherwise.

Done means this demo runs against real accounts. Say "Tim Cook from Apple, I want an internship." The lens shows a brief built from the wearer's Notion profile and public research. Start the conversation and cues appear while two people talk. End it, confirm, and a Notion page with the transcript, the debrief, and new playbook lessons exists. Ask for a second brief and it quotes a lesson from the first conversation.

## What carries over

| Already on `main` | Role in the coach |
| --- | --- |
| Lens display, three-box layout, gestures, text fitting | Unchanged. |
| Pairing, WebSocket link, reconnect, cached state | Unchanged. |
| Mic streaming and `SttPort` with the Deepgram adapter | The live conversation uses the same stream, without the 60-second cap and with speaker labels. |
| `LlmPort` with the Claude adapter and rule-based fallback | Gains brief, cue, and debrief methods. |
| Action plan preview, 5-second undo, plan execution | The debrief's writes go through it. |
| Follow-up stack, `CrmPort`, `CalendarPort` | The calendar hold and the follow-up draft. |
| Telegram bot, Mini App, its API | Pairing, the recap messages, and a conversations list. |
| QR scan | Starts a brief for the scanned handle. |

The warm-intro flow (opt-in card, invite links, intro state machine, pending-intros screens) is not part of the coach. It stays in place while the coach is built, so `main` keeps a working demo, and unit C7 removes it.

## Design decisions

**Research degrades, it never blocks.** `ProfilePort`, `ResearchPort`, and `SocialPort` run in parallel, each with its own timeout. A source that fails or times out is reported to the lens as skipped and the brief is written from what arrived. `Brief.coverage` says how much there was.

**The brief is written for the wearer.** Every line under "Your angle" must cite something in the wearer's Notion profile. The prompt carries the profile and forbids claims about the wearer that are not in it.

**Cues are rate-limited and optional.** The cue engine runs when the other person finishes speaking, when the wearer taps, and never more often than once every few seconds. The model may answer "no cue". One cue is on the lens at a time.

**Speaker labels come from Deepgram.** The stream is diarized. The prompt tells Claude that the wearer is the person pursuing the goal and lets it work out which label that is. The SDK's own `speakerRole` field is used when hardware provides it.

**Nothing is stored unless the wearer says so.** Audio is never written to disk. The transcript lives in relay memory for the conversation and is persisted only by the debrief's Notion write, behind the preview and undo.

**The playbook closes the loop.** The debrief writes dated lessons to one Notion page. `ProfilePort` reads that page for every brief. This is the one feature the demo must show twice.

**One wearer per relay, and Notion is the record.** The relay serves the wearer that `WEARER_NAME` names. The pair command asks the relay for a code with `PAIRING_SECRET`, and the plugin's pairing form redeems it. The relay keeps only what the lens lists; the debrief, the transcript, and the people live in Notion.

**Models by job.** Cues use GPT-6 Luna with reasoning off through the OpenAI-compatible endpoint, because latency decides whether a cue is useful. The brief and the debrief use Claude Opus 5.5, because quality matters more than a few seconds. Both choices are config values, and the evidence is under "Prototype evidence".

## Units

One commit each unless noted. The relay lane and the glasses lane run at the same time. Two relay units never run at the same time.

| Unit | Lane | Change | Check |
| --- | --- | --- | --- |
| C0 | all | Coach contract in `packages/shared`: `Brief`, `Cue`, `Debrief`, the `BRIEF` intent, new messages and plan actions. Both apps compile with stub handlers. | `pnpm check`. Every existing smoke script and simulator walk still passes. |
| C1r | relay | Brief pipeline on fakes. Intent routing for `BRIEF`, the three research ports with fakes, parallel gathering with progress messages, `LlmPort.writeBrief`. | Script: an utterance yields progress messages and a brief. A failing source still yields a brief marked thin. |
| C1g | glasses | Researching screen and brief pages on the fixture link. Home menu for the coach. | Simulator walk through a brief. |
| C2r | relay | Live adapters: Exa for `ResearchPort`, Notion for `ProfilePort`, X for `SocialPort`. Three commits. | Adapter tests on injected clients. Then a real brief for a public figure, which needs the keys. |
| C3r | relay | Live conversation engine. `live_start` and `live_stop`, diarized streaming, turn detection, `LlmPort.cue`, rate limiting. | Script: a scripted two-speaker transcript yields cues at the expected turns and none faster than the limit. |
| C3g | glasses | Live screen. Continuous mic, current cue, last line heard, tap for a cue, double tap to end. | Simulator walk with the scripted relay. |
| C4r | relay | Debrief and writes. `LlmPort.debrief`, the debrief plan, executors for the Notion conversation page, person page, playbook lessons, and Telegram recap. Fakes and the live Notion adapter. | Script: live session to debrief to executed writes on fakes. Then real Notion pages, which needs the token. |
| C4g | glasses | Debrief recap screen feeding the existing preview and undo. | Simulator walk from end of conversation to "Saved". |
| C5 | all | End-to-end simulator walk: brief, live cues, debrief, writes, then a second brief that quotes the new lesson. | Three passes in a row, with timings. |
| C6 | miniapp, relay | Mini App shows conversations and playbook lessons. Bot sends the brief and the recap. | Mini App smoke script. Then in Telegram, which needs the bot token. |
| C7 | all | Remove the warm-intro flow. | `pnpm check` and every remaining script pass. No reference to intros remains. |
| C8 | all | Package the plugin, deploy the relay, write the README and demo script. | Cold-start demo run, three times in a row. |

## What the coordinator needs from you

| Variable in `.env` | Unblocks |
| --- | --- |
| `ANTHROPIC_API_KEY` | Real briefs, cues, and debriefs. |
| `DEEPGRAM_API_KEY` | Real speech with speaker labels. |
| `EXA_API_KEY` | Public research. |
| `NOTION_TOKEN`, plus the id of the page that holds your profile | Reading you, and every Notion write. |
| X API bearer token | Recent posts. Optional. |
| `PAIRING_SECRET` | Pairing real glasses outside dev mode, with `pnpm --filter @wingman/relay pair`. |

## Risks

| Risk | Mitigation |
| --- | --- |
| Research is slow or thin for people with little public footprint. | Progress on the lens, per-source timeouts, an honest coverage label. Demo with a public figure and with one ordinary profile. |
| A cue arrives too late to use. | Fastest model, short prompts, a cap on transcript context. Measure with live keys before tuning anything else. |
| Diarization mislabels speakers. | The prompt reasons from content as well as labels. A tap always forces a cue for the wearer's next line. |
| Three days left. | Fakes first so every unit is checkable today. The warm-intro removal waits until the coach works. |
| Recording concerns. | No audio stored. Transcript saved only on confirmation. Say so in the demo. |

## Prototype evidence

Measured on Nov 26 with a real Exa key and `curl` against `https://api.exa.ai/search`. Each call cost $0.007.

| Question | Request | Result |
| --- | --- | --- |
| Can Exa return a LinkedIn profile? | `category: "people"`, query "Satya Nadella Microsoft CEO" | First hit was `linkedin.com/in/satyanadella` with headline, location, and profile text. 1.4 s. |
| Can it return recent LinkedIn posts? | `includeDomains: ["linkedin.com"]`, `startPublishedDate` three months back | Four posts by the person, dated within the last ten days, with text. 2.0 s. |
| Does a goal-shaped web query help? | "Tim Cook recent interview internships hiring what he looks for" | Articles on what Tim Cook looks for in hires. 0.5 s. |
| Can it return X posts? | `category: "tweet"` | No. The API answers 400, "The tweet category is no longer supported". X posts need the X API. |
| Does `category: "linkedin profile"` still work? | query "Tim Cook Apple CEO" | It returned non-LinkedIn pages. Use `people`. |

Three research calls in parallel should finish in about 2.5 seconds. The brief's total time will be set by Claude, which is unmeasured.

Measured on Nov 26 with the real Claude endpoint, Deepgram, and Notion.

| Question | Request | Result |
| --- | --- | --- |
| Which Claude API does the Azure resource serve? | The OpenAI-style `/openai/v1/chat/completions`, then the Anthropic Messages path | The OpenAI-style path answers 404 `api_not_supported`. The Anthropic Messages path at `<resource>.services.ai.azure.com/anthropic/v1/messages` answers 200. |
| Which models are deployed? | `claude-opus-5-5`, `claude-haiku-5-5`, `claude-sonnet-5-5` | Only `claude-opus-5-5`. The others answer 400 `DeploymentError`. Every job uses the same model. |
| Does forced tool use work? | `tool_choice` of type `tool`, then `any`, then none | Forced choice answers 400. With no `tool_choice` and a system line to always call the tool, the model returned `{ kind: "BRIEF", person: "Tim Cook", company: "Apple", goal: "Get an internship" }` in 2.4 s. |
| How fast is a tiny completion? | 30 output tokens | 1.6 s. This is the floor for a cue. |
| Does the Deepgram adapter work against the real API? | A 2.5 s synthetic clip through `createDeepgramStt` | Transcript "tim cook from apple i want an internship". `finish()` resolved 371 ms after the last frame. |
| Does streaming diarization separate two speakers? | Four synthetic utterances, two voices, `diarize=true`, `endpointing=300` | Speakers labelled 0, 1, 0, 0, 1, all correct. Each final result arrived 0.5 to 0.7 s after its utterance ended. One name was dropped ("I'm Om" became "I'm"). |
| What can the Notion integration see? | `POST /v1/search` | The page "Even G2 Hackathon", which is empty, and another project's pages. No profile content is shared with it yet. |

A cue should therefore reach the lens about 2.5 to 3 seconds after the other person stops speaking, 0.6 s for the transcript and about 2 s for the model. The synthetic voices are cleaner than a real room, so real numbers will be worse.

Measured on Nov 26 on the same Azure resource, to pick the model for live cues. The cue prompt carried a wearer profile, a brief, and a four-line transcript, and asked for one line of at most 110 characters.

| Model (deployment) | API | Time for one cue | What came back |
| --- | --- | --- | --- |
| GPT-6 Luna (`luna-hermes`), `reasoning_effort: none`, streamed plain text | OpenAI-style chat completions | First token 1.7 s, complete in 1.95 s (four runs, 1.7 to 2.2 s) | Lines the wearer can say. Every claim was in the profile. It used curly quotes, which the lens font drops. |
| DeepSeek V4.1 Flash (`DeepSeek-V4.1-Flash`) | OpenAI-style chat completions | 2.05 s (three runs near 2.0 s, one at 5.0 s). The text arrives all at once. | Shorter, and closer to notes than to a line to say. In an earlier JSON run it added claims the profile did not contain ("my glasses HUD is live", "happy to port it"). |
| Claude Opus 5.5 (`claude-opus-5-5`) | Anthropic Messages | 3.9 s median without streaming | Good when it answered. Two of three runs returned empty text because thinking used the 300-token budget. Thinking cannot be disabled on this model. |

Other facts from the same runs. Luna rejects function tools on chat completions unless `reasoning_effort` is `none`. DeepSeek accepted a required tool call in 1.8 s but routed the internship sentence to `FOLLOW_UP` with a bare tool description. The resource also has a `claude-fable-5-2` deployment.

Decision. Cues use Luna with `reasoning_effort: none`, streamed, plain text out. Briefs and debriefs use Opus, where a few more seconds buy quality. The cue model is a config value, and unit C3r reruns this comparison on a scripted conversation before it is final. Cue text is reduced to ASCII before it reaches the lens.

Measured on Nov 26 on `main` with the product's own code and real adapters.

| What | How | Result |
| --- | --- | --- |
| Utterance to brief on the lens | `sim:brief-live`, Satya Nadella at Microsoft, real Exa, real Notion profile, Opus | 9.2 s. Research was done within 1.4 s. The rest is Opus writing. The same walk for Tim Cook took 13.2 s in the worker's run. |
| Intent routing | `eval:llm`, Opus | 20 of 20 correct on the suite as it was before the warm-intro removal. Median 1.3 s, worst 1.8 s. The suite now has 17 sentences (briefs, follow-ups, junk). Rerun on `main` after the removal: 17 of 17, median 1.6 s, worst 3.0 s. |
| End of the other person's sentence to their line on the relay | `eval:live`, two synthetic voices, real Deepgram | Median 0.62 s. |
| End of the other person's sentence to a cue | `eval:live`, real Deepgram, Luna | Median 2.8 s, worst 3.0 s, three of three turns cued. |
| Speaker labels | same run | One of six utterances had a segment with the wrong label: the first word after a change of speaker went to the previous speaker. With two similar male voices in an earlier run, three of six were wrong. |
| Names in speech | same run | "I'm Om" was heard as "I'm", "TurboML" as "Turbom", "smolGPT" as "small GPT". |
| Cue fidelity over ten cues per model | `eval:cue`, worker's judgment against the real profile | Unsupported claims about the wearer: Luna 2 (both small talk), DeepSeek 3 (one a professional claim), Opus 0. Median latency: Luna 1.2 to 1.8 s, DeepSeek 1.3 s, Opus 2.7 to 3.8 s. |

Measured on Nov 26 on `main` with `sim:loop`: the simulator, the real relay, real Exa, the real Notion profile and workspace, Opus for briefs and debriefs, Luna for cues, and scripted speech driven by real microphone frames. One run by the coordinator, three by the worker.

| Step | Coordinator's run | Worker's three runs |
| --- | --- | --- |
| Utterance to first brief on the lens | 13.3 s | 8.1 to 10.3 s |
| Their line on the lens to the cue on the lens | 2.3 s and 3.1 s | 2.2 to 2.9 s |
| Tap to cue | 1.5 s | 1.3 to 1.8 s |
| End of conversation to debrief on the lens | 5.7 s | 5.7 to 6.2 s |
| Confirm to `Saved` (three Notion writes) | 2.9 s | 2.0 to 2.7 s |
| Utterance to second brief | 7.9 s | 7.4 to 7.8 s |

In every run the second brief, for a different person and goal, quoted a lesson that the first conversation's debrief had written to the Notion playbook. The lens saw one page create and no rebuild across the whole walk.

## Status on Nov 26

| Unit | State |
| --- | --- |
| C0, C1r, C1g, C2r, C3r, C3g, C4r, C5, C6m, C7, C8g | On `main`. |
| C8 | The plugin packs. The relay is not deployed. `docs/demo-script.md` holds the demo. |
| Never run against the real service | The X API. |
| Never run on hardware | Everything. Real tap events, glyph coverage, and the speaker tag need a phone and glasses. |
| D1 | On `main`. With `DECISION_*` set and a live cue model, `Microsoft-Decision-1.1` decides each finished turn before the cue model writes. Never run with real speech or on hardware. |
| L3b1 | On `main`. A brief carries up to four prepared answers, shown as `IF ASKED` pages between the say page and the watch page. Nothing in the live conversation uses them yet. |
| L3b1b | On `main`. The brief goes out as soon as it is written, and again with the same id when its prepared answers arrive, up to 20 s later. The lens updates it in place. With `DECISION_*` set, the decision model checks each answer against the profile first. The live conversation copies its brief when it starts, so one started before the answers arrive never sees them. |
| D2 | On `main`. A voice id the coach trusts overrules the decider's speaker. The relay sends `no_cue` when a turn or a tap gets nothing, and the lens leaves `ANALYZING...` at once. A line on a turn that has gone against the wearer shows as `RECOVER - SAY THIS`. |
| D3 | On `main`. Every turn the lens shows as waiting, and every tap, ends in exactly one cue, `no_cue`, or line shown as the wearer's, decided in one place and checked over 600 random sequences. A turn that needs no line makes no cue call, even when the speaker is unsure. When the other person closes before the wearer has made the ask, the coach prompts it once. `sim:loop` passes every check but the objection's cue, which the repeat rule still drops in most runs. |
| L3b2 | With `DECISION_*` set and a brief with prepared answers, a second decision request beside each turn's decision asks which prepared question the turn asks. A turn of theirs that asks one at 0.8 or more gets its prepared answer as the cue, with no cue-model call, once per answer. The live conversation reads answers that arrive after it started from the store. The prepared answer still waits out the four-second gap after the last cue, which in `sim:loop` made it as late as a written cue. |
| H1 | A prepared answer goes to the lens as soon as its turn is decided, replacing any cue there, and the four-second gap starts again from it. A turn matches a prepared question only at 0.9 or more. Four candidate changes to the live coach sit behind `COACH_EXPERIMENTS`, all off by default: `speculate`, `avoid`, `need`, and `opener`. None has been scored by the gym. |
| E2a | On `main`. The gym runs the coach with the decider on or off, records `no_cue`, and gives every missed turn a reason. On the dev set the decider does not change the headline. |
| E2b | Built on the E2a branch. The gym knows the decider's new plans, and replays 49 frozen dev conversations to the live coach with need labels fixed and real cached briefs with prepared answers. A prepared answer sent with no cue call is attributed and marked. One replay run still moves 3.5 points between identical runs; three plays per scenario bring that near 2. |

Measured on Nov 27 in unit D1. The decision model reads a finished turn and answers who spoke it, what kind of turn it is, and the probability that the wearer needs a line. `eval:decider` scores it on 96 simulated gym conversations with the gym judge's labels, split by scenario into a tuning half and a holdout half. A fragment is one piece of a turn as the gym's recogniser cut it, with its recognition errors. The coach acts on a decision when its speaker probability is at least 0.9, and writes a line when the need is at least 0.6.

| Holdout half, final wording | Whole turns (492) | Fragments (1,105) |
| --- | --- | --- |
| Speaker accuracy | 98.2% | 91.9% |
| Decided at 0.9, and right of those | 95.3%, 99.1% | 80.6%, 98.2% |
| Need a line at 0.6: recall, false alarms against the judge | 86.9%, 16.7% | 94.3%, 39.3% |
| Kind agrees with the judge | 66.4% | 44.4% |
| Latency, median and 99th percentile | 347 ms, 526 ms | 345 ms, 541 ms |

`eval:attribution` replays the owner's session under three speaker-id conditions with the real cue model. Four runs, each condition with and without the decider:

| Per conversation of 14 turns | Without the decider | With the decider |
| --- | --- | --- |
| Turns attributed correctly | 13 to 14 | 14 |
| Cues on the wearer's turns, repeats | 0, 0 | 0, 0 |
| Cue model calls | 9 to 11 | 7 to 8 |
| End of a turn to its decided `heard`, median | 0.8 to 1.8 s | 0.35 s |
| End of a turn to its cue, median | 1.8 to 2.1 s | 1.6 to 2.3 s |

A cold connection to the decision model took 2.2 s, past the 1.2 s timeout, and a kept one was still fast after two idle minutes, so the relay opens it when a conversation starts. The conversations are written by a model, alternate strictly, and have one judge, so real speech will score lower.

Measured on Nov 27 in unit D2. The decision request gained a fourth question: the probability that the conversation has just turned against the wearer. Adding it left the other three answers unchanged on the holdout half, unit for unit.

| Holdout half, before and after the fourth question | Whole turns (492) | Fragments (1,105) |
| --- | --- | --- |
| Speaker accuracy | 98.2%, 98.2% | 91.9%, 91.9% |
| Need a line at 0.6: recall, false alarms | 86.9% and 16.7%, the same after | 94.3% and 39.3%, the same after |
| Kind agrees with the judge | 66.4%, 66.4% | 44.4%, 44.4% |
| Latency, median | 350 ms, 347 ms | 348 ms, 351 ms |

The judge did not label recovery moments, so the threshold was set by reading turns. On the tuning half, of the 30 turns of theirs read by hand, the 9 at or above 0.5 held 1 that a person would not call a moment to recover, and the 2 at or above 0.8 held none. Many real moments scored 0.3 to 0.4, so the flag misses more than it catches. The relay flags a line as a recovery at 0.5. On the holdout half that flags 14 of 159 lines on whole turns, and 2 of the 14 read as false alarms.

`eval:attribution`, two runs after D2, the cue model writing every line:

| Per conversation of 14 turns | Without the decider | With the decider |
| --- | --- | --- |
| Turns attributed correctly | 13 to 14 | 14 |
| Cues on the wearer's turns, repeats shown | 0, 0 | 0, 0 |
| Cue model calls | 10 to 11 | 7 to 8 |
| Cues dropped before the lens | 3 to 6 | 1 to 4 |
| End of a turn to its cue, median | 1.5 to 1.8 s | 1.8 to 2.6 s |

`sim:loop` with the decider on, three runs in a row on the final code:

| Step | Result |
| --- | --- |
| End of a turn on the lens to its cue | 2.4 to 3.2 s |
| A quiet turn: `ANALYZING...` until the lens leaves it | 1.3 to 3.0 s, 1 to 2 ms after `no_cue` arrives |
| A stretch of `ANALYZING...` ended by the lens's 6 s timeout | None |
| Notion transcript matches the script | 3 of 3 |
| The objection gets a cue before the other person speaks again | 0 of 3. In-process replays show the drafted answer shares 58 to 69% of its words with the wearer's line "Three teams at TurboML run it in CI", so the repeat rule drops it. Two earlier runs that day passed with `RECOVER - SAY THIS`. |

Measured on Nov 27 in unit L3b1. The brief gained up to four prepared answers: a question the person is likely to ask, at most 53 characters, and the line to say back, at most 110 characters on two lens lines. A second call to the brief model writes them beside the brief. The brief waits at most 2 s after it is written, then goes out without them. `eval:brief -- --panel 3 --ab` ran five people with the real profile, Exa, and Opus, each three times with the answers and three times without, interleaved so both arms met the endpoint at the same speed.

| Person, goal | Time to brief without, with | Writing without, with |
| --- | --- | --- |
| Satya Nadella, pitch a developer tool for agents | 7.4 s, 7.9 s | 6.2 s, 6.9 s |
| Tim Cook, an internship | 5.3 s, 8.1 s | 4.8 s, 7.6 s |
| Jensen Huang, a job on the inference team | 10.1 s, 9.4 s | 9.3 s, 8.9 s |
| Andrej Karpathy, feedback on smolGPT | 10.8 s, 10.6 s | 9.2 s, 10.2 s |
| Patrick Collison, no goal | 5.6 s, 6.6 s | 5.1 s, 6.1 s |
| All 15 briefs, median | 7.4 s, 8.6 s | 5.6 s, 7.4 s |

The answers missed the 2 s wait in 3 of 15 briefs, twice for Tim Cook, and those briefs went out with none. The same answers asked for inside the brief's own call made writing 1.3 to 1.4 s slower at the median in two panels that were not interleaved. Reading the 45 answers that shipped against the profile found 2 that put a skill at TurboML that the profile lists only as a skill, 1 that said PyTorch where the profile says Python, and none with an invented number, name, or result. `sim:loop` showed two IF ASKED pages in both briefs, 11.6 s and 9.7 s after the release.

Measured on Nov 27 in unit D3. A turn whose need for a line is below 0.6 makes no cue call, even when the decider is unsure who spoke it. A trusted voice then names the speaker, and otherwise the end of the conversation does. With 30% of earlier turns left undecided in each request's context, the holdout half barely moves:

| Holdout half | Whole turns (492) | Fragments (1,105) |
| --- | --- | --- |
| Speaker accuracy, all decided and 30% undecided | 98.2%, 98.0% | 91.9%, 91.6% |
| Decided at 0.9, all decided and 30% undecided | 95.3%, 93.5% | 80.6%, 76.0% |

The decision request gained a fifth question: the probability that the wearer has already made the ask. It carries the ask and the wearer's own lines in its instructions, so the shared state is unchanged. The judge did not label this, so every turn the judge called a close was labelled by hand: 46 on the tuning half (8 with the ask not made) and 42 on the holdout half (5 not made). The coach prompts the ask when that probability is below 0.3.

| Ask made, below 0.3 means not made | Tuning half | Holdout half |
| --- | --- | --- |
| Closes with the ask not made, caught | 7 of 8 | 2 of 5 |
| Closes with the ask made, flagged anyway | 0 of 38 | 0 of 37 |
| Agreement | 97.8% | 92.9% |
| Conversations where the ask was prompted, all on a close the wearer had not asked by | 5 of 48 | 2 of 48 |

The decision model answers the same request the same way every time, and the fifth question still moves the other answers a little. On the holdout half, whole turns: speaker 98.2% before and after, need recall and false alarms 86.9% and 16.7% before, 86.9% and 15.5% after, kind 66.4% before, 66.0% after. Fragments: speaker 91.9% and 92.2%, need 94.3% and 39.3% before, 93.7% and 39.3% after, kind 44.4% and 44.8%.

`eval:attribution` after D3, cue model writing every line:

| Per conversation of 14 turns | Without the decider | With the decider, before D3 | With the decider, after D3 |
| --- | --- | --- | --- |
| Turns attributed correctly | 14 | 14 | 13 to 14 |
| Cues on the wearer's turns, repeats shown | 0, 0 | 0, 0 | 0, 0 |
| Cue model calls | 10 to 12 | 7 to 8 | 6 |
| End of a turn to its cue, median | 1.7 to 1.9 s | 1.8 to 1.9 s | 1.7 to 2.3 s |

`sim:loop` with the decider on, three runs in a row on the final code:

| Step | Result |
| --- | --- |
| A stretch of `ANALYZING...` ended by the lens's 6 s timeout | None. A final segment that does not end its turn now goes to the lens as words still being heard, not as a finished turn. |
| Cue model calls per conversation | 5, 5, 5, as before D3. The quiet path without a sure speaker fired once, on the wearer's closing thanks. |
| The objection gets a cue before the other person speaks again | 1 of 3. |

Measured on Nov 27 in unit L3b1b. The brief no longer waits for its prepared answers. It goes out when it is written with none, and the relay sends it again with the same id when the answers arrive, giving them up after 20 s. The answers call still starts beside the brief's own call. The instructions now say that a listed skill is not the wearer's job, and that a project's language is the one the profile names for it.

Before the answers ship, the decision model checks each one against the profile: one yes-or-no question per answer, four in parallel. A labelled set of 77 answers, `apps/relay/src/briefs/grounding-set.json`, holds the 57 answers from one fresh three-round panel and 20 unsupported variants written by hand. Two of the 57 panel answers are unsupported. `eval:brief -- --grounding` scores it. The wording and the threshold were both chosen on this set.

| Threshold | Unsupported caught | Supported dropped |
| --- | --- | --- |
| 0.4 | 20 of 22, 91% | 1 of 55, 2% |
| 0.5 | 20 of 22, 91% | 1 of 55, 2% |
| 0.6, the relay's | 21 of 22, 95% | 2 of 55, 4% |
| 0.7 | 21 of 22, 95% | 4 of 55, 7% |

The first wording dropped concessions and questions back as unsupported: 7 of 55 supported answers at 0.5. One sentence fixed that. Four answers take a median of 0.72 s, not 0.35 s. On two later panels the set never saw, the check caught 4 of 6 unsupported answers and dropped 4 of 109 supported ones. Both misses said Gemma was built in PyTorch, where the profile says Python. The project-language sentence followed, and the final panel had none.

`eval:brief -- --panel 3 --ab`, four runs, each with every person three times with the answers and three times without, interleaved:

| Run | Time to brief, without and with | Answers arrived | Time to answers, median |
| --- | --- | --- | --- |
| 1, first wording of the check | 7.5 s, 6.9 s | 15 of 15 | 10.2 s |
| 2 | 5.9 s, 6.8 s | 15 of 15 | 9.5 s |
| 3 | 6.6 s, 6.8 s | 14 of 15 | 10.0 s |
| 4, final code | 6.1 s, 6.4 s | 15 of 15 | 9.7 s |
| All 60 pairs | 6.6 s, 6.8 s; paired difference 0.29 s | 59 of 60 | 9.9 s |

The one miss gave up at 20 s while the endpoint was slow for both calls. Two calls at once slow the brief's own writing by about 0.4 s, paired. Run 3 also had an arm that asked for the answers only after the brief was written: the brief took 6.6 s, the same as without, and the answers came 14.8 s after the request instead of 10.0 s. Run 4 shipped 54 answers, and reading each against the profile found no unsupported claim. The check dropped 3: one invented a story ("your minimal LLM code is what got me started") and two were supported.

`sim:loop` on the final code: utterance to brief 9.3 s and 9.1 s, to its prepared answers 10.4 s and 9.8 s, two IF ASKED pages in each brief.

Measured on Nov 27 in unit L3b2. The relay's answers writer wrote four prepared answers for each of the 24 scenarios in `evals/decider-turns.json`, from the wearer's profile, the goal, and the person's name, role, and company. In one conversation per scenario, every turn of the other person was labelled by hand with the prepared question it asks, or none, before any matcher ran. The set is `apps/relay/evals/match-turns.json`, and `eval:decider -- --match` scores it.

| By the hand labels | Tuning half | Holdout half |
| --- | --- | --- |
| Question and objection turns that ask a prepared question | 11 of 39, 28% | 7 of 46, 15% |
| All their turns that ask one | 11 of 57 | 9 of 64 |

The match request is one choice question: the prepared questions in their own words, then none, with the last four turns as context. Precision is the share of matches that agree with the label, and recall the share of labelled turns matched to their question. Wordings tried on the tuning half:

| Wording, tuning half | 0.5 | 0.7 | 0.8 | 0.9 |
| --- | --- | --- | --- | --- |
| First: which prepared question does latest_turn ask | 65%, 100% | 73%, 100% | 77%, 91% | 100%, 73% |
| Same, with no context, or eight turns of it | 61%, 100% | 79%, 100% | 77%, 91% | 100%, 73% |
| A follow-up or another question on the topic asks none, in the instructions | 85%, 100% | 100%, 45% | 100%, 27% | 100%, 9% |
| Does it ask the same thing, so its prepared answer replies to it | 73%, 100% | 85%, 100% | 91%, 91% | 90%, 82% |
| The same, with the follow-up clause on the none option | 79%, 100% | 100%, 91% | 100%, 73% | 100%, 27% |
| First, with "or follows up on an answer the wearer already gave" on the none option, kept | 73%, 100% | 83%, 91% | 100%, 91% | 100%, 55% |

The relay matches at 0.8. On the tuning half the highest score for a wrong match is 0.72 and the lowest right one above 0.8 is 0.82. The first wording also reached 100% at 0.9, but with a wrong match at 0.89. The holdout half, once:

| Kept wording, holdout half | 0.5 | 0.7 | 0.8, the relay's | 0.9 |
| --- | --- | --- | --- | --- |
| Precision, recall | 64%, 78% | 83%, 56% | 75% (3 of 4), 33% (3 of 9) | 75%, 33% |
| Each answer sent at most once, as the relay does | 75%, 67% | 100%, 56% | 100% (3 of 3), 33% | 100%, 33% |

The wrong holdout match at 0.8 is a follow-up on a reorder the wearer had already described, scored 0.91 for "Does anyone actually reorder?", whose answer had gone out two turns earlier. A match takes a median of 333 ms, the same as a decision.

Reading the 20 highest-scoring matches across both halves against what had been said: 12 prepared answers are good replies and 8 would sound off. Six of the 8 are off because the conversation had moved on: the wearer had already said the answer, or the turn asked for detail on it. Two asked a different question on the same topic. Of the 12 the relay would send, at 0.8 with each answer once, 11 are good. The one that is not repeats a line the wearer had just said.

`eval:attribution` now gives the brief two prepared answers, one for the founder's "What have you built with agents yourself?". With the decider, that turn's cue was its prepared answer in every condition of two runs:

| With the decider, two runs | (a) correct ids | (b) one id | (c) id changes |
| --- | --- | --- | --- |
| End of that turn to its prepared answer | 370 ms, 366 ms | 357 ms, 357 ms | 375 ms, 394 ms |
| End of a turn to a written cue, median | 2,032 ms, 2,450 ms | 1,999 ms, 1,857 ms | 1,915 ms, 1,976 ms |
| Cue model calls | 6, 3 | 5, 6 | 5, 4 |

The second run failed in condition (c) without the decider, which this unit does not touch: the eval counted a written cue as a repeat at 50% of its words, where the relay's own rule, which stems words differently, measured 45%.

`sim:loop`, four runs on the final relay code, the last also on the final walk:

| Run | Prepared answer sent | End of the turn to it, at the relay | Its decided line to it, on the lens | The objection gets a cue |
| --- | --- | --- | --- | --- |
| 1 | The objection, as "Why wouldn't Copilot or GitHub just build this?", at 0.99 | 3,413 ms | 3,028 ms | Yes, the prepared answer, as RECOVER |
| 2 | None. This brief predicted no Copilot question | - | - | No: the repeat rule dropped the written cue |
| 3 | The objection, as "Copilot already does this. Why do we need you?", at 0.86 | 3,141 ms | 2,787 ms | Yes, the prepared answer |
| 4 | "What does it do?", as "What have you built with agents so far?", at 0.82, a wrong match | 1,080 ms | 2 ms | - |
| 4 | The objection, as "Why wouldn't GitHub Copilot just build this?", at 0.99 | 2,621 ms | 2,241 ms | Yes, the prepared answer, as RECOVER |

For the objection, the prepared answer was ready 0.36 to 0.39 s after the turn ended and then waited out the four-second gap after the cue for the walk's tap, which landed just before the objection. The new check that a sent prepared answer is on the lens within 1 s of its decided line fails in every run that sent one for the objection. The one answer not held, in run 4, reached the lens 2 ms after its line; its decision and match took 1,080 ms. That answer replied to "What does it do?" with what the wearer builds at TurboML, so a match at 0.82 was wrong on live speech. In an earlier run the prepared answer shared half its words with the tap's cue, the repeat rule dropped it, and the cue model's line was dropped too.

Measured on Nov 27 in unit H1. A prepared answer is now sent as soon as its turn is decided, and the relay matches at 0.9. `eval:decider -- --match` at 0.9:

| Each answer sent at most once | Tuning half | Holdout half |
| --- | --- | --- |
| At 0.8, before | 9 sent, precision 100%, recall 9 of 11, 81.8% | 3 sent, 100%, 3 of 9, 33.3% |
| At 0.9, now | 6 sent, precision 100%, recall 6 of 11, 54.5% | 3 sent, 100%, 3 of 9, 33.3% |

Recall falls by 3 of 11 on the tuning half and not at all on the holdout half. The match took a median of 346 ms and 338 ms.

`eval:attribution` now uses the relay's own repeat rule. The four candidates are each behind `COACH_EXPERIMENTS`: `speculate` writes the line while the decider decides the turn, `avoid` tells every write request the wearer's last two lines and the cues shown and retries a repeated planned line once, `need` also writes a line at a need of 0.45 or when the turn went against the wearer at 0.5, and `opener` tells the writer to hold the ask back on the other person's first or second turn that opens or asks. Ranges are over the three speaker-id conditions with the decider, and over the runs:

| Switches, runs | Attributed | Cue model calls | End of a turn to a written cue, median | To a prepared answer | Dropped as repeats | Retries | Speculative kept, discarded | Passed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| None, 2 | 11 to 14 | 4 to 6 | 1.9 to 2.4 s | 349 to 374 ms | 0 to 2 | 0 | - | 1 of 2 |
| `speculate`, 1 | 13 to 14 | 11 to 13 | 1.5 to 2.0 s | 378 to 440 ms | 0 to 1 | 0 | 2 to 4, 7 to 8 | 1 of 1 |
| `avoid`, 2 | 11 to 14 | 4 to 6 | 1.8 to 2.2 s | 362 to 408 ms | 0 | 0 | - | 1 of 2 |
| `need`, 2 | 14 | 6 to 7 | 1.8 to 2.0 s | 361 to 410 ms | 0 to 1 | 0 | - | 0 of 2 |
| `opener`, 1 | 13 to 14 | 4 to 5 | 1.8 to 2.1 s | 354 to 359 ms | 0 | 0 | - | 1 of 1 |
| All four, 2 | 14 | 13 to 17 | 1.4 to 2.5 s | 387 to 473 ms, none in one condition | 0 to 2 | 0 to 1 | 2 to 4, 5 to 9 | 1 of 2 |

Every failure is in code no switch reaches. Twice, with no switch and with `avoid`, condition (b) attributed 11 of 14 with the decider: one voice id for everyone sends most turns to the combined cue call, which named the wearer's "Right." and "Sorry, it's loud in here" as the other person's. Three times the mode without the decider put one cue on a wearer's turn. No configuration showed a repeat.

`sim:loop`, three runs with no switch and two with all four:

| Run | Switches | Prepared answer: end of turn to sent, decided line to the lens | The objection's cue | Cue model calls | Speculative kept, discarded | Failed checks |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | None | None asked: this brief predicted no Copilot question | None: the repeat rule dropped the written line | 6 | - | The objection |
| 2 | None | 353 ms, then shown on returning from the brief page | The prepared answer | 5 | - | The prepared-answer check, measured from the wearer's scroll |
| 3 | None | 356 ms, 0 ms | The prepared answer, 357 ms after its line appeared | 4 | - | None |
| 4 | All four | 507 ms, 0 ms | The prepared answer, 917 ms | 14 | 1, 8 | None |
| 5 | All four | 350 ms, 0 ms | The prepared answer, 350 ms | 14 | 1, 8 | None |

In run 2 the answer arrived while the walk had the brief page up, and the check timed the lens line shown after the walk scrolled back. The check now times the cue message the lens received. With all four switches, `speculate` wrote a line for all 9 turns, since nothing in the walk names the wearer's turns before the decider does, and kept 1. That line reached the lens 1.0 to 1.2 s after its decision. `need` turned the other person's "Speed is not a moat ... I'll connect you by email" turn, at need 0.23 to 0.34 and against 0.57 to 0.70, into a `RECOVER` line in both runs. Without the switch the same turn was quiet or prompted the ask, so on a close that went against the wearer `need` takes the place of the ask. `avoid` retried once in the 12 eval conversations it could act in, and that retry gave a cue; no planned line was dropped as a repeat in the walk. `opener` changed the request for the first question, "What does it do?", but the line read like the line without it, and neither script has an early opening that invites the ask.

Measured on Nov 27 in unit E2a. The gym played the 49 dev scenarios under `follows` four times on the same code, twice with the decider off and twice with it on, at concurrency 12. Each run took 13 minutes.

| Dev set, `follows` | Off, run a | Off, run b | On, run a | On, run b |
| --- | --- | --- | --- | --- |
| Headline | 16.5 [10.4, 23.1] | 22.7 [14.9, 30.3] | 17.7 [8.6, 26.7] | 22.1 [13.1, 31.5] |
| Answer rate | 22% of 231 | 25% of 214 | 21% of 210 | 28% of 207 |
| Harmful cues | 13% | 11% | 11% | 8% |
| Cues in time | 57% | 60% | 44% | 53% |
| Cue latency, median | 2.5 s | 2.5 s | 2.6 s | 2.5 s |
| Cue model time, median and 90th percentile | 1.6 s, 2.5 s | 1.6 s, 2.4 s | 1.6 s, 2.4 s | 1.5 s, 2.3 s |
| Cue model calls per conversation | 10.7 | 10.2 | 4.6 | 4.4 |
| Of those, cues that reached the lens | 40% | 43% | 73% | 74% |
| Decider calls per conversation | 0 | 0 | 10.5 | 10.1 |
| Their turns ending in `no_cue`, median time | 78 of 294, 2.5 s | 59 of 291, 2.4 s | 119 of 286, 1.0 s | 118 of 280, 1.0 s |

The paired difference between the two runs of one mode was 6.3 [-0.8, 14.0] off and 4.5 [-4.7, 13.7] on. With the decider against without it, it was 1.2 [-7.2, 9.9] for the a runs and -0.6 [-8.9, 7.5] for the b runs. The decider leaves the headline where it was, cuts cue model calls by 57%, and lowers the in-time rate. Its line waits about 0.35 s for the decision, against 0.25 s of debounce without it.

Headline points lost to turns that needed a cue and got none in time:

| Reason | Off, a | Off, b | On, a | On, b |
| --- | --- | --- | --- | --- |
| Arrived late | 31.5 | 33.7 | 39.6 | 33.3 |
| Dropped as a repeat of the wearer's words | 17.8 | 13.5 | 10.7 | 11.5 |
| Dropped as a repeat of an earlier cue | 5.7 | 3.4 | 7.7 | 7.1 |
| Decider planned quiet | - | - | 7.9 | 7.2 |
| Cue call failed | 1.7 | 0.3 | 3.1 | 0.0 |
| Other reasons | 0.8 | 0.7 | 0.0 | 2.4 |

Measured on Nov 27 in unit E2b, replaying the 49 frozen dev conversations with real briefs at concurrency 25. Each replay run took 6.5 minutes.

| Replay, dev set | Headline | Answer rate | Harmful | In time | Cue model calls per conversation |
| --- | --- | --- | --- | --- | --- |
| Decider on, six identical runs | 17.0, 11.5, 9.0, 12.6, 12.0, 15.2 | 16% to 23% of 205 | 8% to 15% | 35% to 49% | 4.1 to 4.3 |
| Decider on, the six pooled | 12.9 | 20% | 12% | 43% | 4.2 |
| Decider off | 17.3 [10.8, 23.3] | 17% | 9% | 44% | 10.6 |
| `no_cues` | 0.0 | 0% | - | - | 4.1 |
| `late_3s` | -34.1 [-41.1, -28.0] | 0% | 57% | 0% | 4.1 |
| `always_restate` | -49.4 [-56.5, -41.7] | 0% | 77% | 37% | 4.1 |

Between two identical single runs the paired headline difference was 3.5 points on average over 15 pairs, and 8.0 at most. Labelling one run's cues a second time moved its headline by 0.6 [-1.8, 3.6], and 126 of 144 labels stayed the same. Scoring with every cue in time left the gaps as large, so latency is not the source. The cue model's wording is. Two sets of three identical runs, pooled per scenario, differed by 0.4 [-2.7, 3.6] and 0.8 [-2.5, 3.8]. Each degraded coach scored below three pooled normal runs (12.5) with the interval excluding zero: `no_cues` by 12.5, `late_3s` by 46.6, `always_restate` by 61.9.

The six decider-on runs pooled against the decider-off run: -4.4 [-10.4, 1.1], with 60% fewer cue model calls (4.2 against 10.6 per conversation) and the same in-time rate, 43% against 44%. The off side is one run, so it carries the single-run noise. Replay agrees with E2a that the headline does not separate the two and that the decider saves calls. It does not find more late cues with the decider: 94 late turns off, 78 on in the first on run.

The replay baseline, `replay-baseline` in `history.tsv`, lost headline points to turns that needed a cue and got none in time: arrived late 33.6, dropped as a repeat of the wearer's words 17.6, decider planned quiet 7.5, dropped as a repeat of an earlier cue 5.2, other reasons 2.4.

With a third of the conversations split into pieces, those 16 scored 13.6 against 11.6 unsplit, a difference of 2.1 [-9.0, 12.3]. Half of their cues on the other person's turns came after the first piece, before the turn ended, and count as in time. Two cues fell on the wearer's speech, and 6 of 182 turns were given the wrong speaker, against 1 of 341 in the unsplit ones.

A closed-loop dev run on this code with the decider on and `follows` alone scored 16.3 [9.1, 23.3], against 17.7 and 22.1 for E2a's two decider-on runs. One run cannot show a change smaller than the 4.5-point closed-loop noise.

Measured on Nov 26 after unit P1, which changed how cues are scheduled and how the debrief is laid out.

| What | Result |
| --- | --- |
| The scripted objection that used to get no cue | It now gets one. 3.4 s after the line appeared in the coordinator's run on `main`, and 2.8 to 3.6 s in the worker's four runs. |
| Speaker tag from the Even app | The simulator sends `unknown` for every frame (266 to 268 frames per run), so the override never fires there. |
| Brief written by Luna instead of Opus, same prompt and reader, real research and profile | At low reasoning effort Luna's writing time was 3.2 to 13.1 s against 5.8 to 6.4 s for Opus on the two well-known people, and its angle lines mostly restated the profile. Opus stays the brief writer. Luna with reasoning off wrote in about 5 s on fixture input, and its quality on real cases was not measured. |

## Removed on Nov 27

Unit P1 removed what did not serve the live coach, at the owner's request.

| Removed | What replaces it |
| --- | --- |
| The `Scan badge` home item, the scanning screen, `jsqr`, and the camera permission | Speak and Coach me now. |
| The Telegram bot, `grammy`, the `TELEGRAM_*` variables, and the debrief's recap message | The Notion conversation page holds the recap, the outcome, the next step, and what each side promised. |
| The Mini App, its API, Telegram sign-in, and `PUBLIC_URL` and `MINIAPP_DIST` | Notion holds the talks, the playbook, and the people. `pnpm --filter @wingman/relay pair` prints a pairing code. |
| Spoken follow-ups (`FOLLOW_UP`), messages to people, the calendar hold, the Gmail draft stub, `DECK_URL`, and Telegram handles on contacts | Nothing. Only the bot sent anything, and the calendar and the CRM note were never live. |
| The `telegram_chats` table, the Telegram columns, and the debrief copy in the relay database | Migration 10 drops them. The relay keeps the summary the home screen lists. |

On Nov 29 a smaller Telegram write came back: one optional debrief message, sent over the Bot API with `TELEGRAM_BOT_TOKEN`. Each wearer connects their own chat from the phone page, and a `telegram_chats` table is back to hold the chat id per wearer and the short-lived connect codes. `TELEGRAM_CHAT_ID` is an optional shortcut for the dev wearer. The Mini App, `grammy`, and pairing the glasses through Telegram stay removed.

The debrief's person write now links the conversation page from the person's page on a dated line. `notion:bootstrap` adds Role and Email columns to People, for the wearer to fill in by hand, and adds them to an existing database when run again.

## What the coach loop proof does and does not cover

`sim:loop` proves the lens, the relay, the models, and Notion work together, with speech scripted. `eval:live` proves real speech recognition and real cues at the relay, with synthetic voices and no lens. Nothing has yet run the lens, real speech recognition, and two human voices together. `pnpm demo` is the way to do that by hand.

The privacy tests cover the relay's database and the relay's logs. The plugin logs lens text only in development builds, and the simulator's own debug log records it in `apps/glasses/.sim/`.
