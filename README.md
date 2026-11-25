# Backchannel

Backchannel is an Even Realities G2 plugin that puts your relationship context on the lens during a conversation. It looks up the person in front of you and drafts warm intros and follow-ups through Telegram, Notion, and Google Calendar, which you confirm before anything is sent.

## Layout

| Path | Owns |
| --- | --- |
| `packages/shared` | Domain types, wire protocol, and pure logic shared by every app. |
| `apps/relay` | Node backend: HTTP, WebSocket hub, SQLite, Telegram bot, third-party calls. |
| `apps/glasses` | Even Hub plugin for the G2 lens. |
| `apps/miniapp` | Telegram Mini App for onboarding and pairing. |
| `docs` | Build plan, SDK notes, setup and demo instructions. |

## Commands

- `pnpm install` installs the workspace. Needs Node 22 and pnpm 11.
- `pnpm check` runs lint, typecheck, and tests across every package.
- The build plan lives in `docs/build-plan.md`; the product spec is `spec.md`.
