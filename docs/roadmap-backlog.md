# Wingman Roadmap, Issues & Execution Schedule

Created Nov 27, 2026 to coordinate the post-prototype improvements into conflict-free parallel waves plus a tracked backlog for later implementation.

---

## Active Improvement Tracks & Dependency Schedule

Tasks are scheduled into waves so no two concurrent agents edit the same files. Each agent runs in its own isolated git worktree on Azure Opus 5.5 (`opencode` / `azure/claude-opus-5-5`) with the `poteto-mode` skill enabled.

### Wave 1 — Completed & Merged to `main`

| ID | Task | Goal & Outcome | Owned Files | Status |
| --- | --- | --- | --- | --- |
| **W1-A** | **Groq Fast LLM (`qwen/qwen3.8-27b`)** | Added `azure` / `groq` dialects with Bearer auth, `GROQ_API_KEY` / `GROQ_MODEL` / `GROQ_REASONING_EFFORT` (`none`, `reasoning_format: "hidden"`), and `LLM_CUE_PROVIDER=groq` / `LLM_BRIEF_PROVIDER=groq`. Benchmarked **257 ms median** (579 ms p95, **5.7× faster** than `luna-hermes`) and **708–1,479 ms** for briefs; kept `luna-hermes` default for ungrounded cues because `qwen/qwen3.8-27b` fabricated unsupported experience on 4/10 honesty runs. | `apps/relay/src/config.ts`, `apps/relay/src/ports/llm-openai.ts`, `apps/relay/src/ports/adapters.ts` | **Done** |
| **W1-B** | **WebView Silent Brief Pre-Staging** | Added `stage_brief` / `stage_progress` / `brief_staged` / `stage_failed` protocol messages, "Prepare a brief" sentence form + Ready briefs identity-line list in `apps/glasses/index.html`, `Ready: <Name>` instant-open items on the glasses Home screen, and `sim:stage` simulator walk. | `apps/glasses/*`, `packages/shared/src/protocol.ts`, `packages/shared/src/radar.ts`, `apps/relay/src/ws/session.ts`, `apps/relay/src/radar.ts`, `apps/relay/src/stores/briefs.ts` | **Done** |
| **W1-C** | **3–5 Word Glanceable Memory Cues** | Added `MEMORY_CUE_WORDS` (3–5), hard caps (`MEMORY_CUE_MAX_WORDS = 6`, `MEMORY_CUE_MAX_CHARS = 48`), telegraphic cue prompts, `memoryCue()` shortening, and key-word repeat/echo checks (including `saidCue` in `apps/glasses/src/app/words.ts`). | `packages/shared/src/coach.ts`, `apps/relay/src/ports/cue.ts`, `apps/relay/src/live/cues.ts`, `apps/relay/src/live/attribution.ts`, `apps/glasses/src/app/words.ts` | **Done** |

### Wave 2 — Completed & Merged to `main`

| ID | Task | Goal & Outcome | Depends On | Primary Files | Status |
| --- | --- | --- | --- | --- | --- |
| **W2-A** | **Large Prepared-Answer Bank + Decision Model Selector** | Expanded briefs to up to **12 grounded 3–5 word memory-cue answers** (3 each for hard questions, objections, probes, ask openings). Passing `question + answer` to `Decision-1.1` at threshold `0.8` improved hits from **8 → 15** on the 121-turn bank eval at **342 ms median latency** (p90 372 ms) with zero cue-LLM calls. Fixed grounding to include the wearer's goal (drops fell 24/270 → 7/270), batched grounding 4-at-a-time (~2 s), and added `onPlan` for accurate gym plan tracking. | **W1-C** | `packages/shared/src/coach.ts`, `apps/relay/src/briefs/*`, `apps/relay/src/ports/decider-microsoft.ts`, `apps/relay/src/ports/grounding.ts`, `apps/relay/src/live/decider.ts`, `apps/relay/src/live/service.ts`, `apps/relay/src/gym/coach.ts` | **Done** |

### Wave 3 — Completed & Merged to `main`

| ID | Task | Goal & Outcome | Depends On | Primary Files | Status |
| --- | --- | --- | --- | --- | --- |
| **W3-A** | **Pre-Endpointing Generation (Interim Speculation)** | Starts `Decision-1.1` + prepared-bank matching (and early 3–5 word cue drafting when needed) before STT endpointing finishes (4+ words on punctuation or 400 ms stability hold, capped at 2 runs/turn, skipped when wearer speaks), releasing at turn end with strict staleness checks (**0 ms post-endpoint** when early match lands). Default on (`LIVE_PRE_ENDPOINT=1`). Also fixed an existing `UtteranceEnd` lens-wait bug uncovered by the 600-sequence `lens-property.test.ts`. | **W2-A**, **W1-A** | `apps/relay/src/live/pre-endpoint.ts`, `apps/relay/src/live/pre-endpoint.test.ts`, `apps/relay/src/live/service.ts`, `apps/relay/src/live/lens-property.test.ts`, `apps/relay/src/config.ts` | **Done** |

---

## Backlog — Implement Later

### 1. Real Calendar + Email + CRM Context (Explicitly Deferred for Later)
- **Real Calendar Integration**: Replace `createFakeCalendar` (`apps/relay/src/ports/calendar.ts`) with real Google Calendar / Outlook OAuth sync so upcoming meetings appear automatically on the glasses Home screen and are auto-researched 15 minutes before start time (0 s open latency).
- **CRM / Notion People History in Briefs**: Fix `apps/relay/src/briefs/service.ts` to query prior conversation notes, dates last met, and open commitments directly from the **Notion People database** instead of the unused local SQLite `contacts` store.
- **Email / Thread Context**: Optionally pull recent Gmail / Outlook thread summaries with the attendee so the brief surfaces real relationship context (e.g., open questions, promised decks, previous dates) rather than relying solely on public web search.

### 2. Live Coaching & Ergonomics Enhancements
- **Persistent Goal Milestone Strip**: Show a 1-line progress tracker (`[x] Hook  [>] Proof  [ ] Ask`) on the live lens so the wearer never walks away having forgotten to make the ask.
- **Voice Enrollment for Speaker Attribution**: Built on Nov 29 behind `VOICE_MODEL_PATH`: the relay learns the wearer's voice from each spoken briefing and a speaker verification model (ERes2Net through sherpa-onnx) decides the segments the Even app leaves untagged. Measured on synthetic voices only (`eval:voice`, `eval:live`). Left: a sitting with two real voices, keeping the voiceprint across relay restarts, learning from a conversation with no spoken briefing, and the hosted image.

### 3. Post-Conversation Follow-Through & Compounding Playbook
- **Auto-Draft Follow-Ups & Reminders**: Generate ready-to-send follow-up email/DM drafts citing exact commitments discussed, plus due-date reminders / calendar holds for `"me"` commitments.
- **Situation-Tagged Playbook Retrieval**: Replace the flat 20-bullet Notion playbook cap (`PLAYBOOK_MAX_LESSONS = 20`) with categorized/tagged lessons (*recruiting*, *investor pitch*, *sales discovery*, *networking*) and top-k retrieval per goal so lessons compound over 50+ talks.

### 4. Privacy, Trust & Production Readiness
- **Consent-Safe Defaults & Prepare-Only Mode**: Default verbatim transcript persistence to **off** (saving structured debrief, commitments, and lessons only unless opted in), and add a zero-ambient-listening mode (pre-staged brief + `IF ASKED` flashcards + post-walk voice memo debrief).
- **Strict Grounding Enforcement**: Require every profile claim in cues and prepared answers to trace directly to verified Notion profile snippets, eliminating subtle fabrications (e.g., wrong framework/tool names).
- **Real G2 Hardware Verification & Background Resilience**: Test BLE audio chunking, hardware `speakerRole` tags, OS long-press conflicts, and iOS/Android WebView suspension behavior; surface an explicit lens warning if mic capture drops while backgrounded.
- **Multi-User Deployed Relay**: Deploy the relay behind public HTTPS/WSS, persist pending debriefs safely across restarts, and replace single-owner `.env` pairing with proper user auth.
