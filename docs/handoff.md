# Handoff

Written Nov 27, 2026. The hackathon deadline is Nov 29. This document says what is on `main`, what was still in flight when it was written, and what is left, in order.

## What Backchannel is now

A live sidekick for a conversation, on Even Realities G2 glasses. You say who you are about to talk to and what you want. It researches them and shows a brief. During the conversation it listens and shows the line to say when a question, an objection, or an opening for your ask lands, and stays quiet otherwise. Afterwards it writes a debrief to Notion, and the lessons feed the next brief.

The badge scan, the Telegram bot, and the Mini App were removed on Nov 27. Notion is the record.

## State of `main`

Head when this was written: `a909305` plus this document. `pnpm check` passes with 1,951 tests.

| Piece | State | How it was checked |
| --- | --- | --- |
| Brief with research, playbook, and prepared answers (`IF ASKED` pages) | Works | `sim:brief` on the simulator; `eval:brief` with real Exa and Opus |
| Live lens states: `LISTENING`, `ANALYZING...`, `SAY THIS`, `GOOD - KEEP GOING`, `RECOVER - SAY THIS` | Works | `sim:live` |
| Decision model (`Decision-1.1`) decides each turn: who spoke, kind, whether a line is needed, whether the talk turned against you, whether the ask was made | Works, on | `eval:decider`, `eval:attribution`, gym runs |
| Prepared answer shown when a predicted question is asked | Works, but held back by the four-second gap between cues | `sim:loop` fails that one check on `main`; unit H1 fixes it |
| Debrief, preview with five-second undo, Notion writes | Works | `sim:loop` with real Notion, pages created and cleaned up |
| Pairing | `pnpm --filter @backchannel/relay pair` prints a code for the plugin's form | Relay smoke test; never tried on a phone |
| Simulation gym, closed loop | On `main`, without the decider switch | Baseline in `apps/relay/gym/history.tsv` |
| Anything on real glasses or a phone | Not done | |
| Relay deployed anywhere | Not done | |

## In flight when this was written

Two worker agents were still running. Each works in its own git worktree and finishes with commits on its own branch. To land one: `git cherry-pick` its commits onto `main`, run `pnpm install && pnpm check`, run the walks below, push.

| Unit | Branch, worktree | Delivers | State at 14:30 |
| --- | --- | --- | --- |
| H1 | `t3/implement-h1-unit`, `/Users/om/.t3/worktrees/backchannel/t3-2b29c5b5` | Prepared answers sent at once; match threshold 0.9; four candidate changes behind `COACH_EXPERIMENTS` switches (`speculate`, `avoid`, `need`, `opener`), all off by default | First of five commits made |
| E2b | `t3/gym-runner`, `/Users/om/.t3/worktrees/backchannel/t3-a483cf5f` | The gym's decider switch and miss table brought onto `main`; a replay mode that plays fixed conversations so identical runs agree; real cached briefs; split turns | First of two commits made, replay mode written, measurement runs ahead |

The section "Result of the in-flight units" at the end of this document is filled in when they land.

## Remaining work, in order

### 1. Score the four candidates and keep the winners

This is the tuning the gym was built for. It needs both in-flight units on `main`.

- Add an option to `gym:run` that passes switch names into the live configuration (`LiveConfig.experiments`).
- In replay mode, with the decider on and real briefs, run three times each: no switches, each switch alone, and all four together.
- Keep a switch only if it beats no switches by more than the difference between identical runs, on the headline, with the paired interval excluding zero. Make winners the default and delete their switch. Delete losers and their code. One commit per decision. Log every attempt in `apps/relay/gym/history.tsv`.
- Do not run the test split until the end, and then once, to confirm.

Where the points go today, decider on, closed loop, out of a headline of about 18 to 22:

| Loss | Points | Candidate aimed at it |
| --- | --- | --- |
| Cue arrived after the wearer started replying | 33 to 40 | `speculate`, prepared answers |
| Draft dropped as a repeat of the wearer's words | 11 to 12 | `avoid` |
| Draft dropped as a repeat of an earlier cue | 7 to 8 | `avoid` |
| Decider planned quiet on a turn that needed a line | 7 to 8 | `need` |
| Harmful cue shown in time, often the ask made too early | about 6 | `opener` |

`speculate` is expected to double the cue-model calls per conversation, from about 4.5 back to about 10. The owner asked for fewer calls. Bring the score against the cost before making it the default.

### 2. Try it on real speech and real hardware

Nothing has run on a phone or on glasses, and no session with two human voices has run since the speaker fix.

- Run `pnpm demo` with a real voice setup and note whether speakers are confused and whether cues repeat. The owner's first real session is the reason the speaker work exists: every line was labelled as the other person's and 17 cues fired for 17 turns.
- On glasses: the hardware speaker tag, tap and double-tap events, the microphone stream, and text fitting the lens. `docs/phone-setup.md` and `docs/even-hub-sdk-notes.md` have the details.
- Pair through the plugin's form on the phone. Only the function behind the form has been tested.

### 3. Deploy the relay

The plugin on a phone needs a relay it can reach. The relay runs only on this machine. It needs a public HTTPS and WebSocket address, the `.env` values, and `PAIRING_SECRET`.

### 4. The demo

- `docs/demo-script.md` was written before the lens states, the prepared answers, and the removal. Rewrite it around the live sidekick. The removal unit noted it asks to see a `crm` adapter line the relay never prints.
- Pack with `pnpm --filter @backchannel/glasses run pack:dev` (`run pack`, not `pack`, which is pnpm's own command), then `evenhub create` or `evenhub upload`.

### 5. Known rough edges in the coach

- The objection in the full walk often gets no cue. The written answer restates what the wearer just said and the repeat rule drops it. `avoid` is the candidate fix. The check in `sim:loop` is left failing on purpose when it happens.
- The cue arrives 2.4 to 3.2 seconds after a turn ends with the decider on, against 1.8 to 2.1 without, because the writer waits 0.35 seconds for the decision. `speculate` is the candidate fix.
- The decider stays quiet on demands such as "send me the report names with a date". Its wording says requests to send something need no line.
- The recover flag misses more real moments than it catches. Many score 0.3 to 0.4 against a threshold of 0.5.
- The ask prompt on a closing turn never fired wrongly, and caught 2 of 5 closings on held-out turns.
- Prepared answers cover 15 to 28 percent of the questions people ask in the simulations. The matcher's threshold rests on very few labelled matches; three wrong matches have scored 0.72, 0.82, and 0.89.
- The profile check on prepared answers caught 4 of 6 unsupported answers on fresh briefs. Both misses said a project was built in PyTorch when the profile says Python.
- A conversation started before the prepared answers arrive (about three seconds after the brief) picks them up on the next finished turn.

### 6. Smaller items

- The brief's history for a person read a local contacts list that nothing writes any more. Read the person's row in the Notion People database instead.
- "Follow up with Alex, send him the deck" now opens a brief on Alex. Decide whether that is wanted and set the row in `eval:llm` to match.
- Noticing the other person has finished before the recogniser says so. A probe called 57 of 57 whole turns finished and 4 of 57 turns cut at 70 percent of their words, on clean punctuated text. Not built.
- Posts from X in the brief need a token and a handle lookup through the X API. Optional.
- Gym: some scenarios cannot be won from the wearer's profile (for example `unhappy-renewal-4`); the judge is lenient and calls an opening question such as "What did you want to discuss?" not needing a line, which a person would dispute.

### 7. Housekeeping

- Revoke the keys that were pasted into chat, after the demo: Azure, Exa, Deepgram, Notion.
- About 45 worktrees and branches from finished units sit under `/Users/om/.t3/worktrees/backchannel`. They can be removed with `git worktree remove` once nothing is running. The branch `e2a-on-main` is superseded when E2b lands.
- The Role and Email columns on the Notion People database are filled in by hand.

## How to run things

From the repository root. Live services are chosen by what is in `.env`; with nothing set, everything runs on fakes.

| Purpose | Command |
| --- | --- |
| Lint, types, tests | `pnpm check` |
| The demo on the simulator with a local relay | `pnpm demo` |
| A pairing code | `pnpm --filter @backchannel/relay pair` |
| Simulator walks on fixtures | `pnpm --filter @backchannel/glasses sim:smoke`, `sim:relay`, `sim:brief`, `sim:live` |
| The whole loop with real models and Notion | `pnpm --filter @backchannel/glasses sim:loop` |
| Speaker attribution on a replay of the owner's session | `pnpm --filter @backchannel/relay eval:attribution` |
| The decision model on labelled turns | `pnpm --filter @backchannel/relay eval:decider -- --set holdout` |
| Brief timing and prepared answers for five people | `pnpm --filter @backchannel/relay eval:brief -- --panel 3 --ab` |
| A gym run | `pnpm --filter @backchannel/relay gym:run -- --set dev --policies follows --label <name>` |
| Compare two gym runs | `pnpm --filter @backchannel/relay gym:compare -- <run A> <run B>` |
| Read one gym conversation | `pnpm --filter @backchannel/relay gym:show -- <run> <scenario>` |

The walks accept `--vite-port`, `--automation-port`, and `--relay-port`. The demo uses 8787 and 5173.

## Figures on record

| Measure | Value | Source |
| --- | --- | --- |
| Gym headline, coach before the speaker fix | about -25 (worse than silence) | Old runs restated |
| Gym headline, baseline after the speaker fix | 20.4 [11.3, 29.0] | `history.tsv` |
| Gym headline, decider off, on | 16.5 and 22.7; 17.7 and 22.1 | Unit E2a, four dev runs |
| Difference between identical closed-loop runs | 4.5 to 6.3 points | Unit E2a |
| Cue-model calls per conversation, decider off, on | about 10.5, about 4.5 | Unit E2a |
| Who spoke, decider, held-out whole turns and fragments | 98.2%, 91.9% | `eval:decider` |
| Decision model latency | median about 350 ms | `eval:decider` |
| Turn end to written cue | 1.8 to 3.2 s | `sim:loop`, `eval:attribution` |
| Turn end to prepared answer, when not held by the gap | 0.36 to 0.39 s | `eval:attribution` |
| Utterance to brief | 6 to 13 s | `eval:brief`, `sim:loop` |
| Prepared answers arrive after the brief by | about 3 s, in 59 of 60 briefs | `eval:brief` |

## Rules that must keep holding

- Notion: write only under the "Even G2 Hackathon" page, through the ids in `.env`. Never call workspace search. Never touch another page the token can see. Never modify the profile page from code.
- The transcript goes only to the Notion conversation page. The relay's database and logs hold no transcript text; tests enforce it.
- `.env` holds every credential. Never print or commit it. Worker checkouts that copied it must delete their copy.
- Suggestions stay grounded in the wearer's profile.
- Never kill processes by port or name on this machine. Another tool listens on 8791 and restarts itself. Kill only the process ids you started.
- The gym's scenario set, judge, and score stay fixed between runs that are compared. The test split is for a final confirmation only.

## Where things are

| Path | What |
| --- | --- |
| `spec.md` | Product spec |
| `docs/build-plan.md` | Design decisions, every unit's status, every measured table |
| `docs/product-plan.md` | Product direction, including the owner's direction for the Cluely-style live screen |
| `apps/relay/src/live/` | The live coach: conversation, speaker attribution, decider plans, cues, the one-outcome rule (`lens.ts`) |
| `apps/relay/src/ports/` | Adapters: cue model, decision model, brief model, Notion, Exa, Deepgram |
| `apps/relay/src/briefs/` | Research, brief writing, prepared answers, the profile check |
| `apps/relay/src/gym/`, `apps/relay/gym/` | The simulation gym, its scenarios, and its history |
| `apps/relay/evals/` | Labelled turns for the decision model and the matcher |
| `apps/glasses/src/app/` | Lens state, reducer, and rendering |
| `apps/glasses/scripts/` | Simulator walks and the demo |
| `docs/decisions.tsv` | The decision trail for the whole build: what was decided, why, the evidence, the result |

The briefs given to each worker, and the coordinator's checklist, are in `.audit/` on this machine only; git ignores that folder.

## Result of the in-flight units

Not landed yet when this was written.
