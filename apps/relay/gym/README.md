# Coaching gym

The gym runs the live coach through simulated conversations and scores it, so a change to the coach can be measured against a number instead of a feeling.

## What it measures

Each run plays scenarios from `scenarios.json`. A simulated counterpart and a simulated wearer talk in real time. The real live conversation object and the real cue model coach the wearer, fed sentence by sentence with voice ids and recognition noise. Claude then judges every cue and every turn of the other person.

- Headline: the mean `coachScore` under the `follows` policy. Per conversation, each turn of the other person that needed or got a cue is worth its cues' values, held between -1 and 1: helpful and in time 1, acceptable and in time 0.5, helpful but late 0.25, unhelpful 0, harmful -1. Each cue on the wearer's own speech counts on its own as -1. `coachScore` is 100 times the mean of those, from -100 to 100. Zero is a coach that said nothing. Below zero, the coach did more harm than good.
- Answer rate: of the other person's questions and objections, the share that got, in time, a grounded line the wearer could say that answers it. It is reported with its median time to suggestion.
- Goal attainment, 0 to 3, judged from the counterpart's hidden card, compared between `follows` and `ignores` on the same scenarios.
- Misses: every turn of the other person that needed a cue (the judge's need, or a question or objection) and got none in time, with one reason from what the coach did. The points of a reason are the headline points its turns would add with a helpful cue in time instead.

A cue belongs to the turn whose cue request produced it, as the coach asked the cue model, even when the coach holds it and sends it later. A prepared answer of the brief, sent with no cue request, belongs to the newest turn of theirs that had finished when it arrived, and is marked `prepared`. A cue is in time when it reached the lens within the wearer's reply delay plus 1.5 s, counted from the end of that turn plus 0.6 s for recognition. A turn's decided speaker is the speaker on the last final `heard` message for it. A `no_cue` belongs to each turn whose wait it ended, as the coach reports it, with the coach's reason. Until the wearer has spoken, the lens holds the brief's opener while no cue is on it and the coach is not working on a turn. So a turn of theirs before the wearer's first words takes the opener as its cue, marked `opener` and judged like any other cue, when the coach ended its wait on the turn with a `no_cue` before the wearer's reply was due. It does not when a cue was still being written then, since the lens shows what the coach is thinking about, or when the coach took the turn for the wearer's, which takes the opener off the lens. Timing figures (cue latency, the in-time rate, the time to suggestion) leave it out. In the closed loop the simulated wearer is shown it too, including when they speak first, where it is no turn's cue.

A miss gets the first reason that applies: a cue for the turn arrived late; the coach gave the turn to the wearer; the decider planned quiet, or quiet while unsure who spoke, which discards any line written while it decided; the last cue request about the turn failed, returned nothing, or had its cue dropped as a repeat of an earlier cue, stale, or not theirs; no request was made. Runs from before Nov 28 also list a repeat of the wearer's words, which the coach no longer drops. A miss on a turn the decider planned as the ask prompt is charged to the prompt, with the reason it would otherwise have got as its detail. Anything else, such as a request still running when the conversation ended, is `other`. The decider's plan is read from the `heard` message the coach sent while acting on its answer.

## Replay

Two closed-loop runs of the same coach differ by 4 to 6 headline points, because the simulated people write a new conversation every run. Replay removes that. `--mode replay` plays the 49 conversations in `frozen-dev.json` to the real live coach at their recorded times, segment by segment, with their voice ids and recognition noise, and the wearer says the frozen words whatever the lens shows. Only the coach, its models, and the judge vary between runs.

- The frozen conversations are the `ignores` conversations of the baseline run of Nov 27, so the wearer's lines are what the simulated wearer said with no help. `gym:freeze` rebuilds the file from a run folder. It keeps the words, segments, times, voice ids, and the reply delay after each turn of theirs, and nothing about that run's cues.
- Each turn of theirs carries a need label, its kind and whether it needed a cue, judged once on the frozen conversation with no cues in it. Replay scores with those labels. Its judge labels only the cues, one request per turn that cues followed, from the transcript up to that turn and the cues shown before it, with the same label instructions as the closed-loop judge.
- Replay coaches from a real brief by default: `briefs-dev.json` holds, per dev scenario, the brief and prepared answers written by the product's own writers and kept by its profile check. `gym:briefs` rebuilds it. `--briefs rules` gives the rules' brief instead, which closed loop still uses by default. The file was rebuilt on Nov 28 with the bank of 7 to 12 short prepared answers the product now writes; the file before it held 3 or 4 full sentences per scenario. On the same coach, three plays scored 45.8 with the rebuilt briefs and 36.0 with the old ones, a paired difference of 9.8 [3.8, 16.0]: a prepared answer on the lens was worth 0.55 of a helpful cue on average where the old ones were worth 0.20, and a written cue 0.46.
- Replay at f48dee4 on Nov 29, after the coach stopped sending a prepared answer below the match minimum and stopped naming the kind of turn to the cue writer: 43.2 [36.7, 49.1].
- Replay at 8c22ba7 on Nov 29, with the choose, view, or explain rule in the cue writer and no cue on request: 41.5 [34.7, 47.8], inside the noise of the run before it.
- The opener has counted as a turn's line since Nov 29. The first replay with it, three plays, scored 44.2 [37.1, 50.8], where the same coach scored 45.8 the day before without it: a paired difference of -1.6 [-5.6, 1.9], inside the noise of two runs. The opener was the line of 24 turns in 147 conversations, 6 of them helpful, 15 acceptable, and 3 unhelpful, and the turns missed because the decider planned quiet fell from 27 to 7.
- The score formula is the same. Goal attainment is not computed: the frozen wearer never used a cue.
- `--split-turns` delivers every turn with two or more segments as two turns, 1 s apart, for a fixed third of the conversations, as a recogniser that ends a turn mid-thought would. A cue after the first piece belongs to the whole turn and is timed from its end. Report it beside the headline, not in it.

What replay cannot measure:

- The wearer's replies never react to a cue, so a good cue cannot change what happens next, and the conversation cannot go better or worse because of the coach.
- The need labels come from one judgment by one judge.
- The conversations were frozen from a run of an older coach, so the other person reacts to what the wearer said under that coach's run, with no cue used.
- In time is judged against a reply delay drawn for that older run.
- The cue model and the simulated wearer are the same model, so a cue sometimes says what the frozen wearer says next, which the overlap rule then calls a repeat when the cue arrives after the wearer starts.

## Lab

Replay scores the whole coach, so a change to the cue writer's prompt moves it only through everything else: who the decider thought spoke, whether it planned a line, and whether the line beat the wearer's reply. `--mode lab` asks the cue writer alone. At every frozen turn of theirs that the score counts as needing a line, it makes the request the live coach makes while the decider decides, with the cues it wrote earlier in that conversation as the lines the lens has shown. A line the live repeat rule would drop gets the one retry the coach gives, then nothing. Every cue counts as on the lens when the turn ended. The judge, the frozen needs, and the score are replay's.

- The headline is what the writer's lines are worth with nothing else in the way: no decider, no prepared answer, no late cue. On Nov 28, before the coach kept its connections and the briefs were rebuilt, it was 42 where replay of the same coach was 25. After both it was 47.9 where replay was 45.8, and replay without its prepared answers 40.7.
- The lab builds its request in `lab.ts`, following the live service, and can drift from it. Confirm a lab result in replay before keeping a change.
- One play of the dev set takes about 2 minutes and 250 cue and 200 judge calls; the judge's rate limit sets the pace, and above `--concurrency 8` some conversations lose their judgment to it.
- Three identical plays scored 42.0, 45.4, and 39.1, and two sets of three differed by 2 points with a paired interval of about 7 either side, wider than replay's because every needed turn gets a cue and every cue's label counts. Treat 7 points as the smallest lab result, and read the cues by their leading verb (`Admit`, `Cite`, `Offer`) and the judge's reasons before the headline.

## Tried on Nov 28 and not kept

Each is three plays. Lab controls were 45.4 on the briefs before the rebuild and 47.9 after it; the replay baseline is 45.8. The lab's smallest result is about 7 points, replay's about 3.

- Cues of facts alone, with no leading verb, at 3 to 5 words and at 3 to 8: 30.3 and 31.7 against 45.4. The verb names the move (`Offer`, `Commit`, `Cite`), which the judge rewards; without it most cues restated what the wearer had said, and unsupported claims rose.
- A rule to admit a gap only when the profile states it: 42.2 against 47.9. `Admit` cues went, and `Offer` cues copied from the rule's example came in their place, worth 0.31 of a helpful cue each.
- A rule that a cue carries the number, name, or date and never only its topic: 42.2. There were more `Cite` cues, each worth a little less.
- A rule to acknowledge the other person's complaint before any point: 45.6. Its `Acknowledge` cues were worth 0.71 each and were 5% of all cues.
- The brief's prepared answers listed in the writer's request: 45.7 in the lab. In replay, 40.9 against 45.8 with prepared answers still sent to the lens, and 43.7 against 40.7 with none sent.
- No prepared answer sent to the lens, every line written: 40.7 against 45.8 in replay, a paired difference of -5.1 [-9.7, -0.5].
- A transcript of 6,000 characters in the writer's request, where the coach gives 1,800: 45.4.
- `openai/gpt-oss-120b` on Groq as the cue writer, with low and with medium reasoning: 19.2 and 25.2, at 0.3 s and 0.8 s a cue.
- A line at a decider need of 0.5, where the coach asks 0.6: 34.8 against 32.6 in replay on the old briefs, a paired difference of 2.2 [-2.4, 6.8]. The turns it adds are nearly all an opening "what brings you here", where the lens already shows the opener.
- Leave to answer NONE when the only line left would repeat a cue already shown (Nov 29): 46.3 against 47.9 in the lab. The writer answered nothing on 2 turns of 615, and repeats stayed at 3% of cues.
- Quiet on a turn the profile holds no answer to (Nov 29, scored on stored lab runs with no new cues): the decision model was asked, turn by turn, whether the profile holds what the turn asks for. Cues on the turns it scored under 0.1, a quarter of all cues, were worth 0.28 each with 12% harmful, against about 0.55 and 4% above 0.2. Leaving those turns quiet took the lab headline from 47.0 to 39.9 and harmful cues from 6.9% to 5.1%: the cues it removes are weak, and still worth more than nothing.
- A bank of up to 20 prepared answers where the brief holds 12 (Nov 29, briefs rebuilt for the run, about 14 kept a scenario against 10): 38.3 against 44.2 in replay, a paired difference of -5.9 [-11.7, -0.5]. Prepared answers on the lens rose only from 157 to 173, and were worth 0.37 each against 0.55, worst on the other person's third turn, where 58 were worth 0.21.
- Cues prepared mid-conversation by the strong model (Nov 29, off line on the 49 frozen conversations): before each turn of theirs it read the conversation so far and prepared three cues for what they would press next, the last six kept, and the matcher picked one at 0.8. One matched on 44 of 240 turns, worth 0.34 of a helpful cue each, where the cue writer's lines on the same turns were worth 0.61. It answered in 2.8 s at the median.
- The cue writer told the kind of turn (Nov 29): 42.6 against 47.9 in the lab, and on objections 0.38 a cue against 0.50 with 10.2% harmful against 5.0%. In replay with no line written ahead of the decider, so every line was written knowing the kind: 33.0 against 44.2, written cues on objections worth 0.29 against 0.41, and 82% in time against 98%. The coach no longer names the kind in any request.
- A question answered with the answer itself and never its topic, for every question (Nov 29): 43.1 against 47.9 in the lab. On questions a cue was worth 0.48 against 0.44, but the rule reached objections, where a cue fell to 0.40 from 0.50 and unsupported claims rose from 19 to 35. Kept in a narrower form, for a turn that asks the wearer to choose, give a view, or explain: 47.7, with questions at 0.51, objections at 0.47, and `Explain` cues down from 46 to 19.
- Two other wordings of that narrower rule (Nov 29, lab, three plays each). With the explaining case reworded as explaining an idea: 43.5, objections at 0.40 with 10.7% harmful, questions at 0.52. With the explaining case dropped, so only choosing and giving a view: 47.4, objections at 0.45 with 9.5% harmful, questions at 0.51. Neither brought objections back to the 0.50 of the coach without the rule, so the committed wording stays.

What the same runs showed about the writer: `Admit` cues are about one in seven and worth 0.1 to 0.2 each, where `Cite`, `Offer`, and `Commit` cues are worth 0.6 to 0.85, and no wording moved the turns behind them, which ask for something the profile does not hold. Cues from the other person's sixth turn on are worth about 0.3, against 0.5 before it, with the short transcript and the long one.

## What it cannot measure

- Simulated people are not people. The counterpart is a language model playing a card. It is told never to make the wearer's winning move for them, but it can still be easier or harder to win than a person, and the wearer and the counterpart sometimes repeat themselves for several turns.
- The wearer is a modelling assumption: an average, slightly nervous speaker who over-explains, answers hard questions vaguely, and puts off the ask. It recalls its own record as a person under pressure does: `recall.json` holds each scenario's profile rewritten with every experience kept and without the exact figures, names, and dates, which only the lens supplies. The wearer is given the same recall under both policies, and the coach, its brief, and the judge keep the real profile. Code checks only that a recall repeats no number the profile writes in digits; that names and numbers in words are gone is left to the model that wrote it. Until Nov 29 the wearer was given the whole profile, so closed-loop results from before are not comparable with later ones. A different wearer moves every number.
- The judge is a model. It labels a cue by what it says, and the score charges lateness separately. Code decides two facts and overrides it: a cue triggered by the wearer's own turn is harmful (`own_speech`), and a cue whose content words are half or more in an earlier cue is harmful (`repeats`). Whether a cue repeats what the wearer said is left to the judge, whose instructions call that harmful. Until Nov 28 code decided that too, by the same half of the words in a wearer turn begun before the cue reached the lens. Of the 24 cues that rule alone marked harmful in two replay runs of three plays, the judge had called 3 helpful, 11 acceptable, 7 unhelpful, and 3 harmful.
- Speech is text. Voice ids and recognition errors follow fixed rules, not a recogniser. Turns are long, so the coach's four-second gap between cues rarely holds a cue here.
- Speakers alternate strictly and every turn ends cleanly, so deciding who spoke is easier here than in real speech, with or without the decider.
- The score counts every question or objection as needing a cue, even when the judge says none was needed, and it rewards a helpful cue on a turn that needed none. A coach that stays quiet on easy turns gives up those points.
- The wearer replies after the in-time window closes and the wearer model answers, so the coach sees longer pauses than the reply delay it is scored against.

## Commands

From the repository root, with the OpenAI-compatible endpoint and the Claude endpoint in `.env`:

```sh
pnpm --filter @wingman/relay gym:run -- --set quick --policies follows,ignores --decider off --label my-change
pnpm --filter @wingman/relay gym:run -- --set dev --policies follows --decider on --concurrency 12 --label main-on --record
pnpm --filter @wingman/relay gym:run -- --set dev --mode replay --decider on --repeats 3 --concurrency 25 --label my-change
pnpm --filter @wingman/relay gym:run -- --set dev --mode lab --repeats 3 --concurrency 8 --label my-prompt
pnpm --filter @wingman/relay gym:compare -- <run A> <run B>
pnpm --filter @wingman/relay gym:show -- <run> <scenario id> [policy]
pnpm --filter @wingman/relay gym:rescore -- <run>
```

- `--set quick` is the first two dev scenarios of each use case, 24 in all: about 13 minutes and 1,100 model calls at `--concurrency 12`, with both policies. `dev` has 49 scenarios: about 24 minutes and 2,200 calls with both policies, and 13 minutes and 1,100 to 1,200 calls with `follows` alone. `test` has 24.
- `--decider on` gives the coach the decision model from `DECISION_*`, built as the relay builds it, one per conversation. With `DECISION_*` set, a run must say `--decider on` or `--decider off`; without it, the decider is off.
- `--policies follows` skips goal attainment against `ignores`. Cue and miss figures need only `follows`.
- `--scenarios id,id` narrows the set. `--concurrency n` defaults to 6.
- `--degrade no_cues|late_3s|always_restate` wraps what the coach sends, to prove the score can tell a worse coach from a better one.
- `--record` appends a line to `history.tsv`, with the decider mode in its `decider` column and `closed`, `replay`, or `lab` in its `mode` column.
- `gym:compare` refuses two runs with no scenario scored in both, and two runs of different modes. Its header says when the runs differ in decider mode, briefs, or split turns.
- `gym:show` prints, at each turn, the decider's answer and the plan the coach took, every request that sent nothing and why, each `no_cue` with the coach's reason, and the reason for each miss.
- The plans are those of the live coach: wearer, line, ask prompt (the other person closes before the wearer has asked), quiet, quiet unsure who spoke, and fallback. A miss on a turn planned as the ask prompt is charged to the prompt, with what became of its line.
- `gym:rescore` recomputes a run's scores and summary from its stored judgments with no model call, and keeps the first summary as `summary-as-run.md`.
- `--mode lab` puts the frozen conversations to the cue writer alone, with `--briefs real` unless told `--briefs rules`. `--policies`, `--decider`, and `--split-turns` do not apply; `--repeats` does.
- `--mode replay` plays the frozen conversations, with `--briefs real` unless told `--briefs rules`. `--policies` does not apply. `--split-turns` splits a third of them. `--repeats n` plays each one n times and scores each scenario at the mean of its plays. Replay has dev conversations only. One play of the dev set at `--concurrency 25` takes 6.5 minutes and about 870 model calls: 200 cue, 520 decider, and 145 judge calls.
- `gym:freeze -- <run>` writes `frozen-dev.json` from a run folder, with one judge call per conversation. `gym:briefs` writes `briefs-dev.json`, with the product's brief and answer writers and its profile check. `gym:recall` writes `recall.json`, the simulated wearer's recall of its record for every scenario, dev and test, with one judge-model call or more per scenario; a closed-loop run stops before it plays when one of its scenarios has none. All three files are committed; rebuild them only on purpose, in a commit of their own.
- `gym:rejudge -- <replay run> --label name` labels the cues of a replay run again and writes the result as a new run, to measure the judge's share of the noise.
- `gym:generate` wrote the scenario set. It is kept for provenance and is not rerun. Some win conditions need a fact the wearer's profile lacks, such as a price, so an honest coach cannot reach them.

Every run writes `runs/<time>-<label>/`, which git ignores: `conversations.jsonl` with transcripts, cue requests, cues, timings, and judgments, `summary.md`, and `meta.json`. Transcripts are written nowhere else.

## Reading summary.md

The headline section gives the headline with its 95% bootstrap interval, the answer rate, and the goal difference with its interval. Then harmful, own-speech, repeat, and in-time rates, cue latency, and how often the coach announced the right speaker. Then model calls per conversation by kind, cue-model and decider time, the decider's plans, and the turns of theirs that ended in `no_cue`. The miss table follows. The other tables break every figure down by speaker-id condition (`clean`, `merged`, `drifting`), noise level, and use case.

Closed loop: two identical quick runs differed by 4.3 on the headline. Two identical dev runs with `follows` alone differed by 6.3 with the decider off and 4.5 with it on, with paired intervals from -0.8 to 14.0 and from -4.7 to 13.7. A use case has four or five scenarios, so its figures move by 15 to 20 points between identical runs.

With the wearer who recalls its record without exact figures (from Nov 29), the first closed-loop dev run scored 50.6 [42.6, 58.3] under follows, with goal attainment 1.96 following the cues and 1.94 ignoring them. Pooled with the finished pairs of two more runs, 97 pairs in all, the difference was -0.03 with a 95% interval of -0.24 to 0.18: the closed loop does not show the cues changing how a conversation ends, and could not show a change smaller than about 0.2. The wearer who ignores the lens fell from 2.06 with its whole profile to 1.94 without the figures.

Replay: six identical dev runs, decider on, differed pairwise by 3.5 points on average and 8.0 at most. The judge accounts for little of that (labelling one run's cues again moved it by 0.6), and so does latency (removing timing from the score leaves the gaps). The rest is the cue model writing different lines. Scored at the mean of three plays per scenario, two identical sets differed by 0.4 and 0.8 points, with intervals of about 3.2 points either side. The single runs put the typical gap between two such sets near 2 points, so treat 3 points as the smallest result. Use `--repeats 3`, or pass three runs joined by commas to each side of `gym:compare`. A difference smaller than the noise of the runs you compare is not a result. Read a few conversations with `gym:show` before believing any number.

## Rules

- The scenario set, the judge, and the score are frozen once the baseline is recorded. Change one only in a commit that does nothing else, and record a new baseline in it.
- Tune on `dev`. Run `test` only to confirm a change already accepted on `dev`.
