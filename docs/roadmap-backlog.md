# Backchannel Roadmap, Issues & Execution Schedule

Created Nov 27, 2026 to coordinate the post-prototype improvements into conflict-free parallel waves plus a tracked backlog for later implementation.

---

## Active Improvement Tracks & Dependency Schedule

Tasks are scheduled into waves so no two concurrent agents edit the same files. Each agent runs in its own isolated git worktree on Azure Opus 5.5 (`opencode` / `azure/claude-opus-5-5`) with the `poteto-mode` skill enabled.

### Wave 1 — Parallel Now (Disjoint File Ownership)

| ID | Task | Goal & Fix | Owned Files (No Overlap) | Status |
| --- | --- | --- | --- | --- |
| **W1-A** | **Groq Fast LLM (`qwen/qwen3.8-27b`)** | Add Groq provider support (`GROQ_API_KEY`, Bearer auth in `llm-openai.ts`, `qwen/qwen3.8-27b` reasoning/thinking config) and benchmark latency + cue quality against `luna-hermes` / Claude. | `apps/relay/src/config.ts`, `apps/relay/src/ports/llm-openai.ts`, `apps/relay/src/ports/adapters.ts` (+ tests & benchmark notes) | **Running** |
| **W1-B** | **WebView Silent Brief Pre-Staging** | Add a sentence/person input form in the Even Realities phone WebView (`apps/glasses/index.html`) to silently pre-stage a brief ahead of time, display the resolved identity line in the WebView, and expose staged briefs on the glasses Home screen for instant tap-to-open with zero voice trigger and zero wait. | `apps/glasses/*`, `packages/shared/src/protocol.ts`, `packages/shared/src/radar.ts`, `apps/relay/src/ws/session.ts`, `apps/relay/src/radar.ts`, `apps/relay/src/stores/briefs.ts` (+ tests) | **Running** |
| **W1-C** | **3–5 Word Glanceable Memory Cues** | Replace full 110-char teleprompter sentences with ultra-short **3–5 word memory cues** (e.g., `Cite 40ms p95 proof`, `Pivot -> warm intro ask`) so the wearer never loses eye contact and cues stay usable even 1–2 s into a reply. Update cue prompt, validation, repeat/echo thresholds, and unit tests. | `packages/shared/src/coach.ts`, `apps/relay/src/ports/cue.ts`, `apps/relay/src/live/cues.ts`, `apps/relay/src/live/attribution.ts` (+ tests) | **Running** |

### Wave 2 — Queued (Starts After Wave 1 Merges to `main`)

| ID | Task | Goal & Fix | Depends On | Primary Files |
| --- | --- | --- | --- | --- |
| **W2-A** | **Large Prepared-Answer Bank + Decision Model Selector** | Generate a much larger bank of concise 3–5 word prepared memory cues per brief (e.g., 10–15 covering likely questions, objections, openings, and follow-up probes) and have the decision model (`Decision-1.1`) select the best prepared answer or `none` — eliminating live generation latency on most turns. Includes fixing the gym `onPlan` reporting hook (`docs/handoff.md` item 1) and calibrating match thresholds to minimize false positives. | **W1-C** (3–5 word cue format), benefits from **W1-A** (Groq speed) | `packages/shared/src/coach.ts`, `apps/relay/src/briefs/draft.ts`, `apps/relay/src/briefs/prompt.ts`, `apps/relay/src/briefs/service.ts`, `apps/relay/src/ports/decider-microsoft.ts`, `apps/relay/src/live/decider.ts`, `apps/relay/src/live/service.ts`, `apps/relay/src/gym/coach.ts` |

### Wave 3 — Queued (Starts After Wave 2 Merges to `main`)

| ID | Task | Goal & Fix | Depends On | Primary Files |
| --- | --- | --- | --- | --- |
| **W3-A** | **Pre-Endpointing Generation (Interim Speculation)** | Start matching prepared answers and/or speculatively drafting memory cues **before** STT endpointing finishes (using stable interim transcripts and early turn-completion detection), cancelling/replacing cleanly if the speaker continues, so cues land right as the other person stops speaking (<500 ms post-turn). | **W2-A** (decider selector & `live/service.ts`), **W1-A** (Groq low-latency inference) | `apps/relay/src/live/service.ts`, `apps/relay/src/live/conversation.ts`, `apps/relay/src/ports/stt-deepgram.ts`, `apps/relay/src/live/lens.ts` |

---

## Backlog — Implement Later

### 1. Real Calendar + Email + CRM Context (Explicitly Deferred for Later)
- **Real Calendar Integration**: Replace `createFakeCalendar` (`apps/relay/src/ports/calendar.ts`) with real Google Calendar / Outlook OAuth sync so upcoming meetings appear automatically on the glasses Home screen and are auto-researched 15 minutes before start time (0 s open latency).
- **CRM / Notion People History in Briefs**: Fix `apps/relay/src/briefs/service.ts` to query prior conversation notes, dates last met, and open commitments directly from the **Notion People database** instead of the unused local SQLite `contacts` store.
- **Email / Thread Context**: Optionally pull recent Gmail / Outlook thread summaries with the attendee so the brief surfaces real relationship context (e.g., open questions, promised decks, previous dates) rather than relying solely on public web search.

### 2. Live Coaching & Ergonomics Enhancements
- **On-Demand Full Line Expansion**: Keep default live cues at 3–5 word memory cues, with single tap (`cue_request`) optionally expanding to a short full sentence when the wearer is genuinely stuck.
- **Persistent Goal Milestone Strip**: Show a 1-line progress tracker (`[x] Hook  [>] Proof  [ ] Ask`) on the live lens so the wearer never walks away having forgotten to make the ask.
- **Voice Enrollment for Speaker Attribution**: Capture a 10-second enrollment sample of the wearer's voice to anchor speaker separation in noisy rooms / multi-speaker settings without relying solely on text heuristics or unverified Even OS role tags.

### 3. Post-Conversation Follow-Through & Compounding Playbook
- **Auto-Draft Follow-Ups & Reminders**: Generate ready-to-send follow-up email/DM drafts citing exact commitments discussed, plus due-date reminders / calendar holds for `"me"` commitments.
- **Situation-Tagged Playbook Retrieval**: Replace the flat 20-bullet Notion playbook cap (`PLAYBOOK_MAX_LESSONS = 20`) with categorized/tagged lessons (*recruiting*, *investor pitch*, *sales discovery*, *networking*) and top-k retrieval per goal so lessons compound over 50+ talks.

### 4. Privacy, Trust & Production Readiness
- **Consent-Safe Defaults & Prepare-Only Mode**: Default verbatim transcript persistence to **off** (saving structured debrief, commitments, and lessons only unless opted in), and add a zero-ambient-listening mode (pre-staged brief + `IF ASKED` flashcards + post-walk voice memo debrief).
- **Strict Grounding Enforcement**: Require every profile claim in cues and prepared answers to trace directly to verified Notion profile snippets, eliminating subtle fabrications (e.g., wrong framework/tool names).
- **Real G2 Hardware Verification & Background Resilience**: Test BLE audio chunking, hardware `speakerRole` tags, OS long-press conflicts, and iOS/Android WebView suspension behavior; surface an explicit lens warning if mic capture drops while backgrounded.
- **Multi-User Deployed Relay**: Deploy the relay behind public HTTPS/WSS, persist pending debriefs safely across restarts, and replace single-owner `.env` pairing with proper user auth.
