# Coaching gym

The gym runs the live coach through simulated conversations and scores it, so a change to the coach can be measured against a number instead of a feeling.

## What it measures

Each run plays scenarios from `scenarios.json`. A simulated counterpart and a simulated wearer talk in real time. The real live conversation object and the real cue model coach the wearer, fed sentence by sentence with voice ids and recognition noise. Claude then judges every cue and every turn of the other person.

- Headline: the mean `coachScore` under the `follows` policy. Per conversation, each turn of the other person that needed or got a cue is worth its cues' values, held between -1 and 1: helpful and in time 1, acceptable and in time 0.5, helpful but late 0.25, unhelpful 0, harmful -1. Each cue on the wearer's own speech counts on its own as -1. `coachScore` is 100 times the mean of those, from -100 to 100. Zero is a coach that said nothing. Below zero, the coach did more harm than good.
- Answer rate: of the other person's questions and objections, the share that got, in time, a grounded line the wearer could say that answers it. It is reported with its median time to suggestion.
- Goal attainment, 0 to 3, judged from the counterpart's hidden card, compared between `follows` and `ignores` on the same scenarios.
- Misses: every turn of the other person that needed a cue (the judge's need, or a question or objection) and got none in time, with one reason from what the coach did. The points of a reason are the headline points its turns would add with a helpful cue in time instead.

A cue belongs to the turn whose cue request produced it, as the coach asked the cue model, even when the coach holds it and sends it later. It is in time when it reached the lens within the wearer's reply delay plus 1.5 s, counted from the end of that turn plus 0.6 s for recognition. A turn's decided speaker is the speaker on the last final `heard` message for it. A `no_cue` message belongs to the newest turn that had ended when it arrived, since the lens stops waiting on that turn.

A miss gets the first reason that applies: a cue for the turn arrived late; the coach gave the turn to the wearer; the last cue request about the turn failed, returned nothing, or had its cue dropped as a repeat of an earlier cue, a repeat of the wearer's words, stale, or not theirs; the decider planned quiet; no request was made. Anything else, such as a request still running when the conversation ended, is `other`. The decider's plan is read from the `heard` message the coach sent while acting on its answer.

## What it cannot measure

- Simulated people are not people. The counterpart is a language model playing a card. It is told never to make the wearer's winning move for them, but it can still be easier or harder to win than a person, and the wearer and the counterpart sometimes repeat themselves for several turns.
- The wearer is a modelling assumption: an average, slightly nervous speaker who over-explains, answers hard questions vaguely, and puts off the ask. It never taps for a cue. A different wearer moves every number.
- The judge is a model. It labels a cue by what it says, and the score charges lateness separately. Code decides two facts and overrides it: a cue triggered by the wearer's own turn is harmful (`own_speech`), and a cue whose content words are half or more in an earlier cue, or in a wearer turn begun before the cue reached the lens, is harmful (`repeats`). The overlap rule cannot tell a repeat from an answer that builds on the wearer's last words, so it also catches some good follow-ups and closing confirmations.
- Speech is text. Voice ids and recognition errors follow fixed rules, not a recogniser. Turns are long, so the coach's four-second gap between cues rarely holds a cue here.
- Speakers alternate strictly and every turn ends cleanly, so deciding who spoke is easier here than in real speech, with or without the decider.
- The score counts every question or objection as needing a cue, even when the judge says none was needed, and it rewards a helpful cue on a turn that needed none. A coach that stays quiet on easy turns gives up those points.
- The wearer replies after the in-time window closes and the wearer model answers, so the coach sees longer pauses than the reply delay it is scored against.

## Commands

From the repository root, with the OpenAI-compatible endpoint and the Claude endpoint in `.env`:

```sh
pnpm --filter @backchannel/relay gym:run -- --set quick --policies follows,ignores --decider off --label my-change
pnpm --filter @backchannel/relay gym:run -- --set dev --policies follows --decider on --concurrency 12 --label main-on --record
pnpm --filter @backchannel/relay gym:compare -- <run A> <run B>
pnpm --filter @backchannel/relay gym:show -- <run> <scenario id> [policy]
pnpm --filter @backchannel/relay gym:rescore -- <run>
```

- `--set quick` is the first two dev scenarios of each use case, 24 in all: about 13 minutes and 1,100 model calls at `--concurrency 12`, with both policies. `dev` has 49 scenarios: about 24 minutes and 2,200 calls with both policies, and 13 minutes and 1,100 to 1,200 calls with `follows` alone. `test` has 24.
- `--decider on` gives the coach the decision model from `DECISION_*`, built as the relay builds it, one per conversation. With `DECISION_*` set, a run must say `--decider on` or `--decider off`; without it, the decider is off.
- `--policies follows` skips goal attainment against `ignores`. Cue and miss figures need only `follows`.
- `--scenarios id,id` narrows the set. `--concurrency n` defaults to 6.
- `--degrade no_cues|late_3s|always_restate` wraps what the coach sends, to prove the score can tell a worse coach from a better one.
- `--record` appends a line to `history.tsv`, with the decider mode in its `decider` column.
- `gym:compare` refuses two runs with no scenario scored in both, and says in its header when the runs differ in decider mode.
- `gym:show` prints, at each turn, the decider's answer and the plan the coach took, every request that sent nothing and why, each `no_cue` with the coach's reason, and the reason for each miss.
- The plans are those of the live coach: wearer, line, ask prompt (the other person closes before the wearer has asked), quiet, quiet unsure who spoke, and fallback. A miss on a turn planned as the ask prompt is charged to the prompt, with what became of its line.
- `gym:rescore` recomputes a run's scores and summary from its stored judgments with no model call, and keeps the first summary as `summary-as-run.md`.
- `gym:generate` wrote the scenario set. It is kept for provenance and is not rerun. Some win conditions need a fact the wearer's profile lacks, such as a price, so an honest coach cannot reach them.

Every run writes `runs/<time>-<label>/`, which git ignores: `conversations.jsonl` with transcripts, cue requests, cues, timings, and judgments, `summary.md`, and `meta.json`. Transcripts are written nowhere else.

## Reading summary.md

The headline section gives the headline with its 95% bootstrap interval, the answer rate, and the goal difference with its interval. Then harmful, own-speech, repeat, and in-time rates, cue latency, and how often the coach announced the right speaker. Then model calls per conversation by kind, cue-model and decider time, the decider's plans, and the turns of theirs that ended in `no_cue`. The miss table follows. The other tables break every figure down by speaker-id condition (`clean`, `merged`, `drifting`), noise level, and use case.

Two identical quick runs differed by 4.3 on the headline. Two identical dev runs with `follows` alone differed by 6.3 with the decider off and 4.5 with it on, with paired intervals from -0.8 to 14.0 and from -4.7 to 13.7. A difference smaller than that is not a result. A use case has four or five scenarios, so its figures move by 15 to 20 points between identical runs. Read a few conversations with `gym:show` before believing any number.

## Rules

- The scenario set, the judge, and the score are frozen once the baseline is recorded. Change one only in a commit that does nothing else, and record a new baseline in it.
- Tune on `dev`. Run `test` only to confirm a change already accepted on `dev`.
