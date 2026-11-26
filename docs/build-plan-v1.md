# Backchannel build plan

This plan turns `spec.md` into commits. Each unit below is one commit that ends in a check you can rerun. The coordinator writes briefs, reviews diffs, runs the checks, and commits. Opus 5.5 workers write the code.

Done means the section 8 demo runs end to end against real accounts. Whisper "Elena from TonX" and the dossier appears. Whisper "Intro Elena to Alex", tap, and a real Telegram account receives the opt-in card. That account taps Accept, the intro goes out, the Notion row flips to Connected, and the glasses show the confirmation.

## Layout

One pnpm workspace rooted at `backchannel/`.

| Path | Owns |
| --- | --- |
| `packages/shared` | Domain types, the wire protocol, and pure logic shared by relay and glasses. No I/O. |
| `apps/relay` | Node 22 backend. HTTP, WebSocket hub, SQLite, Telegram bot, and every third-party call. |
| `apps/glasses` | Even Hub plugin. Vite and TypeScript on `@evenrealities/even_hub_sdk`. |
| `apps/miniapp` | Telegram Mini App. Onboarding, account connections, pairing code. |
| `docs` | This plan, SDK notes, setup and demo instructions. |

## Design decisions

**Every third-party service sits behind a port with a fake and a live adapter.** The ports are `TelegramPort`, `CrmPort`, `MailPort`, `CalendarPort`, `SttPort`, and `LlmPort`. Each port is defined in the unit that first calls it, together with its fake. Config parsing picks the live adapter when its credentials exist and the fake otherwise. `GET /health` reports which is which. Every unit can be verified before its credentials arrive, and the demo never depends on a service that is down.

**The glasses talk to the relay through one `RelayLink` port.** It sends a `ClientMessage` and delivers each `ServerMessage`. A fixture link answers from the demo dataset in `packages/shared`, so the plugin runs with no relay. Unit 2.2 adds the WebSocket link.

**Three structures carry the domain.** They live in `packages/shared` and are chosen before any logic is written.

```ts
// 1. Intro lifecycle. A pure reducer over this table. Repeated callbacks are no-ops.
//    DRAFT          --send-->    PENDING_OPT_IN
//    PENDING_OPT_IN --accept-->  CONNECTED
//    PENDING_OPT_IN --decline--> DECLINED
//    DRAFT          --discard--> removed
type IntroStatus = "DRAFT" | "PENDING_OPT_IN" | "CONNECTED" | "DECLINED";

// 2. What the wearer asked for, and what will be sent. The preview screen renders
//    an ActionPlan. Execute runs exactly the enabled actions in it.
type Intent =
  | { kind: "LOOKUP"; query: string }
  | { kind: "WARM_INTRO"; personA: string; personB: string; context: string }
  | { kind: "FOLLOW_UP"; person: string; asks: string[] }
  | { kind: "UNKNOWN"; transcript: string };

type PlannedAction =
  | { kind: "TG_OPT_IN"; to: string; text: string }
  | { kind: "TG_MESSAGE"; to: string; text: string }
  | { kind: "NOTION_LOG_INTRO"; summary: string }
  | { kind: "NOTION_SAVE_CONTACT"; name: string; note: string }
  | { kind: "GCAL_HOLD"; title: string; startIso: string; endIso: string; free: boolean };

// 3. The glasses UI. One reducer (state, event) -> { state, effects } and one pure
//    render(state) -> PageSpec. The SDK shell only applies PageSpecs and forwards events.
type Screen =
  | { kind: "radar" }
  | { kind: "dossier" }
  | { kind: "listening" }
  | { kind: "preview" }
  | { kind: "countdown" };
```

**The glasses own the 5-second undo.** The relay sends nothing until the client sends `execute` after the countdown ends. A dead WebView or a dropped connection during the countdown sends nothing.

**The wire protocol is two discriminated unions**, `ClientMessage` and `ServerMessage`, validated with zod where bytes enter the relay or the plugin. Code past that boundary trusts the types.

**Telegram limits shape Flow B.** A bot cannot message a user who has never started it, and it cannot create group chats. The opt-in card reaches targets who have started the bot. For anyone else the relay returns a deep link `t.me/<bot>?start=intro_<id>` that the wearer forwards. On Accept the bot sends each reachable party the other's handle with a tailored intro, and sends the wearer a ready-to-forward message for any unreachable party.

**Telegram chat history is a stretch.** The Bot API cannot read the wearer's private chats. The core dossier reads Notion, Gmail, Calendar, and what the bot has seen. A GramJS reader is unit 6.4.

**The lens is drawn with text containers and an app-drawn cursor.** `docs/even-hub-sdk-notes.md` records that a list container cannot change without a full page rebuild, which flickers on hardware, while `textContainerUpgrade` does not flicker. `render(state)` returns a `PageSpec`. The display adapter sends a text upgrade when only content changed and a rebuild when the layout changed.

**Every screen uses the same three text boxes.** They are a title line, a body that captures input, and a hint line. Because the geometry never changes, every screen change is a text upgrade and the lens never flickers. The two-column Radar mockup in the spec becomes stacked lines. Unit 6.2 can add the status image to Radar at the cost of one rebuild on entry.

**Gestures follow what the SDK delivers.** The inputs are tap, double tap, scroll up, scroll down, long-press start, and long-press release. There is no sideways swipe and no timed hold. The system can claim a long press for its own menu, so every hold has a tap path.

| Spec gesture | Built as |
| --- | --- |
| Hold to speak | Long-press start opens the mic and release closes it. Radar has a Speak item, and a tap on the Dossier starts listening. A second tap stops. |
| Tap to bookmark on the Dossier | Dropped. The tap is the fallback for hold to speak, which the demo needs more. |
| Hold 2 s to send | The Send item on the preview starts the countdown on tap. A press held 2 s, timed in the reducer, does the same. |
| Swipe to cancel | Double tap leaves the preview. Any input cancels the countdown. |

**The plugin reconnects by itself.** The WebView loses its socket and mic when the phone suspends it. On `FOREGROUND_ENTER_EVENT` the plugin reconnects, asks the relay for a fresh snapshot, and reopens the mic if it was listening.

**Voice has a typed fallback.** The simulator may not deliver microphone audio. A dev-only transcript box on the phone page feeds the same intent pipeline. The demo labels it when used.

## Units

Each unit is one commit. The check column is what the coordinator runs before committing. `pnpm check` means typecheck plus unit tests across the workspace.

### Phase 0. Foundations

| Unit | Change | Check |
| --- | --- | --- |
| 0.1 | Workspace scaffold. pnpm workspace, shared tsconfig, vitest, lint, `pnpm check`. | `pnpm install && pnpm check` exits 0 on a clean clone. |
| 0.2 | `packages/shared`. Domain types, intro reducer, `Intent`, `ActionPlan`, wire protocol schemas. | Reducer tests cover every transition and every illegal one. Protocol round-trip tests. |

### Phase 1. Glasses plugin on the simulator, fixtures only

| Unit | Change | Check |
| --- | --- | --- |
| 1.1 | `apps/glasses` scaffold. Bridge boot, display port with SDK and in-memory adapters, one page on the lens. | The simulator shows the page. Screenshot saved. |
| 1.2 | Screen reducer and renderers for Radar, pending intros, Dossier, and listening, fed by a fixture relay link. Gesture mapping. | Reducer and render tests. Scripted simulator walk through radar, dossier, listening, and back. |
| 1.3 | Action preview, countdown with undo, toast, lifecycle handling, double-tap exit. | Tests prove no `execute` effect fires when any input arrives during the countdown. Simulator walk. |

### Phase 2. Relay core

| Unit | Change | Check |
| --- | --- | --- |
| 2.1 | `apps/relay` scaffold. Config parsing, SQLite migrations, contact and intro stores, `/health`. | `pnpm check`. Store tests on an in-memory database. `curl /health` answers from a running server. |
| 2.2 | Pairing codes, device tokens, WebSocket hub, radar snapshot from the stores and a fake `CalendarPort`. | Script pairs a client against a running relay, receives the snapshot, and looks up a contact. |
| 2.3 | Glasses WebSocket link with reconnect. Pairing form on the phone page. Last snapshot cached in bridge storage. | Simulator shows relay data and recovers after a relay restart. |
| 2.4 | Rule-based intent router and warm-intro plan builder behind `LlmPort`. Plans stored with a DRAFT intro. | An utterance over the socket returns a stored plan. Discard removes it. |
| 2.5 | Execute a plan and complete the double opt-in on fake `TelegramPort` and `CrmPort`. | Scripted Flow B against the fakes, from utterance to an accepted intro pushed to the client. |

### Phase 3. Telegram

| Unit | Change | Check |
| --- | --- | --- |
| 3.1 | grammY bot by long polling as the live `TelegramPort`. `/start`, reachable-chat registry, opt-in buttons, invite deep link. | Tests on an intercepted Bot API transport. Then the bot answers `/start` in a real chat, which needs the bot token. |
| 3.2 | Mini App. `initData` validation, onboarding, pairing code, connection status. | Mini App opens from the bot and shows a code that pairs the simulator. Needs a tunnel. |
| 3.3 | Live double-opt-in intro. Opt-in card with inline buttons, callback handlers, completion messages. | A real second account taps Accept and the glasses show the confirmation. |

### Phase 4. Voice and intent

| Unit | Change | Check |
| --- | --- | --- |
| 4.1 | Live `LlmPort` on Claude. Intent routing by tool call, intro drafting, dossier compression. | Fixture set of utterances routes to the expected intents. Needs the Anthropic key. |
| 4.2g | Glasses forward microphone PCM as binary frames while recording. Pairing mirrored into WebView storage. | Simulator run reports frames and bytes sent. Cold start shows the radar without pairing again. |
| 4.2r | Relay accepts audio frames, `SttPort` with a scripted fake, live Deepgram streaming adapter. | Scripted voice path against the fake. Adapter tests against a local server. Then a recorded 16 kHz clip yields the expected transcript, which needs the Deepgram key. |
| 4.3 | Flow B end to end on the simulator. | Utterance to preview to countdown to opt-in card to Accept to lens confirmation, with timings recorded. |

### Phase 5. Cross-app dossier and writebacks

| Unit | Change | Check |
| --- | --- | --- |
| 5.1 | Live `CrmPort` on Notion. People search, Warm Intros rows, a bootstrap script that creates both databases. | Row appears and flips to Connected in the real workspace. Needs the Notion token. |
| 5.2 | Google OAuth through the Mini App. Gmail thread search. Calendar next attendee on Radar. | Next real calendar attendee shows on Radar. Needs the Google OAuth client. |
| 5.3 | Dossier synthesis. Parallel search across sources, Claude compression, cache. | Lookup returns a 3-line card. Time from transcript to card recorded against the 2-second target. |
| 5.4 | Flow C follow-up stack. Telegram message, Notion note, Calendar hold, per-item toggles. | All three writes land in the real accounts from one confirmation. |

### Phase 6. Stretch and demo

| Unit | Change | Check |
| --- | --- | --- |
| 6.1 | QR and badge capture. | A scanned handle opens its dossier. |
| 6.2 | Radar status image, 288 by 144 greyscale. | Simulator screenshot. |
| 6.3 | Deploy the relay, package the plugin, write the demo script and README. | Cold-start demo run, three times in a row. |
| 6.4 | Optional GramJS reader for Telegram chat history. | Last-touchpoint line comes from a real chat. |

## Order and parallelism

Phase 0 blocks everything. After 0.2, phase 1 and unit 2.1 touch disjoint apps and run at the same time in separate worktrees. Each worker makes one commit on its own branch. The coordinator reviews the diff, reruns the checks, and cherry-picks it onto `main`. Unit 2.3 joins the two. Phases 3 to 5 run in order because each adds to the same relay modules. The lockfile is the one file two parallel workers both change, so the coordinator regenerates it when landing the second of a pair.

## What the coordinator needs from you

| Needed by | Item |
| --- | --- |
| 3.1 | A Telegram bot token from @BotFather and the bot's username. |
| 3.3 | A second Telegram account, or a friend, to play the intro target. |
| 4.1 | An Anthropic API key, or an OpenRouter key. |
| 4.2 | A Deepgram API key, or a Groq key for Whisper. |
| 5.1 | A Notion internal integration token, and one page shared with that integration to hold the two databases. |
| 5.2 | A Google Cloud OAuth client ID and secret with Gmail and Calendar scopes, with your account as a test user. |
| Any time | Whether you have G2 hardware or will demo on the simulator only. |

Secrets go in `.env` at the repository root, which git ignores. `.env.example` lists every variable.

## Risks

| Risk | Where it lands | Mitigation |
| --- | --- | --- |
| The system menu claims a long press before the plugin sees it. | 1.2, 1.3 | Every hold has a tap path, listed under "Gestures follow what the SDK delivers". |
| The simulator differs from hardware in fonts, list focus, and image handling. | Phase 1 | The simulator's automation port drives input and saves lens screenshots for every glasses unit. Anything hardware-only is listed under "Unverified" in the SDK notes. |
| The firmware font drops glyphs it lacks, such as check marks and bullets. | 1.2 | Lens text stays ASCII until a glyph is confirmed on hardware. |
| The intro target has not started the bot. | 3.3 | Deep-link fallback described above. |
| Google OAuth verification delays. | 5.2 | Use a test-user client in testing mode. |
| Claude latency breaks the 2-second dossier target. | 5.3 | Cache per contact, compress with the fastest Claude model, show raw facts first. |
