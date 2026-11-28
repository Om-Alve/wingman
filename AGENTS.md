# Backchannel — Agent Engineering Guide

## Core Principle: Simplicity and General Solutions

Simplicity is the best way to build this project.

- **No band-aids or constrictive hard-coding:** Whenever something feels constrictive, hard-coded, or like a band-aid workaround for a deeper problem (e.g. brittle keyword lists, ad-hoc regex piles, fragile special-case thresholds, or stacked patches over a broken upstream signal), remove it and replace it with a clean, general solution.
- **Fix root causes, not symptoms:** Prefer solving the underlying signal or architecture problem (e.g. genuine speaker separation, proper probability math, clean state transitions) over layering heuristics to hide mistakes.
- **Prefer small, composable, readable modules:** Every abstraction should earn its keep. Delete dead code and unused toggles instead of leaving them around.
- **Model-first where semantics belong, code-first where invariants belong:** Use deterministic code for safety invariants, timing/state machines, and acoustic/DSP signals; let models handle open-ended language semantics instead of hard-coding English phrase tables.

## Verification & Hygiene

- Run `pnpm check` (lint, typecheck, and tests across all packages) before considering any change complete.
- Never print, log, or commit secrets or `.env` values. Never log conversation transcripts or PII in relay logs.
- Keep live-coaching behavior grounded in measurable tests or simulation evals (`eval:decider`, `gym:run`).
