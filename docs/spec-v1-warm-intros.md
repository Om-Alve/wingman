# Backchannel — Discreet Conference Wingman & 1-Tap Warm-Intro Engine for Even G2

> **Tagline:** Never forget who you're shaking hands with — and execute double-opt-in Telegram warm intros, CRM logs, and follow-ups in one tap on your R1 ring before you walk away.

---

## 1. Product Overview & Differentiation

### The Problem
At conferences, Demo Days, investor dinners, and networking events, founders, VCs, and BD leads meet 30–50 people in a single day:
* Pulling out your phone mid-conversation to search someone's Telegram history, Gmail thread, or bio is socially awkward.
* You promise *"I'll introduce you to @alex!"* or *"Let's grab coffee Thursday"* — and 80% of those warm intros and follow-ups die in unread notes.

### Why Even G2 Is the Exact Right Form Factor
Even G2 looks like normal eyeglasses with zero camera and zero speaker. Glancing at a subtle 3-line green card in your periphery while shaking hands — then tapping your **Even R1 ring** in your pocket as you walk away — turns networking from stressful phone-juggling into an effortless superpower.

### Differentiation vs. Existing Even Hub Apps
| Existing App | What It Does | What's Missing (Backchannel's Edge) |
| :--- | :--- | :--- |
| `Who's Who G2` (GitHub) | Static offline contact cards from `.vcf`/`.ics` (Read-only) | No live Telegram/Gmail/Notion search, no voice capture, zero outbound actions |
| `Chesly`, `Glance`, `Heads Up`, `TeleGlance` | Generic Telegram inbox triage & AI message replies | Just notification readers — no relationship graph, no CRM, no **double-opt-in warm intro** workflow |
| **Backchannel** | **Relationship Radar + Warm-Intro Engine** | **Live cross-app dossier (Telegram + Gmail + Notion + Calendar) + 1-tap Telegram Bot Double-Opt-In Warm Intros + CRM & Calendar writeback** |

---

## 2. Hackathon Track & Judging Alignment

* **Primary Track:** **04 · AI Assistants & Work** *(wide open)*
* **Secondary Track:** **01 · Messaging & News** *(genuine cross-track workflow)*
* **Special Prize Target:** **Best Telegram Integration (\$1,000)** — uses **Telegram Bot + Telegram Mini App + Telegram Account/Chats** in one deeply integrated flow!
* **In-Scope Listed APIs:** **Telegram (Bot API, Mini App, MTProto/GramJS or Bot relay)**, **Notion**, **Google Workspace (Gmail, Google Calendar)**, **Claude** (or **OpenRouter**)
* **Supporting Infrastructure:** Streaming STT (Deepgram Nova / Groq Whisper), OCR for conference badges/QRs via SDK phone camera helper (`captureImageFromCamera`).

### Rubric Mapping
| Criterion | Weight | How Backchannel Scores High |
| :--- | :---: | :--- |
| **Usefulness on G2** | 30% | Every judge (TVM Ventures, Daos Hub, Even Realities — hosting Demo Day in Dubai!) lives this exact conference/networking pain weekly. |
| **Read & Write** | 25% | Reads Telegram + Gmail + Notion + Calendar dossiers; writes **double-opt-in Telegram Bot intros**, **Notion CRM entries**, **Gmail follow-ups**, and **Calendar invites** in 1 tap. |
| **Technical Execution** | 20% | Clean Telegram Mini App onboarding (solves WebView auth!), interactive Telegram Bot inline-button state machine for double-opt-in intros, real-time WebSocket sync to G2. |
| **UX for Display & Voice** | 15% | Ultra-scannable 3-line contact dossiers, 288×144 greyscale relationship/intro-status badges, 4-second voice-to-multi-action previews, 5-second undo bar. |
| **Business Potential & Safety** | 10% | Obvious paid SaaS for VCs, founders, and BD teams. **Double-opt-in** prevents spammy cold intros + 5-second visual cancel countdown before any Telegram/Gmail send. |

---

## 3. End-to-End User Flows

### Flow A: Instant Periphery Dossier (**READ** — 3 Zero-Friction Triggers)
1. **Trigger 1 — Whisper Lookup:** Hold R1 and speak softly (*"Elena from TonX"* or *"Check @alexchen"*).
2. **Trigger 2 — Calendar Auto-Load:** Automatically surfaces the dossier of your next **Google Calendar** attendee 10 minutes before the meeting.
3. **Trigger 3 — 1-Tap QR / Badge Capture:** Select `[Scan QR/Badge]` to invoke the Even Hub SDK phone camera (`captureImageFromCamera`) → extracts Telegram `@handle`, name, and company automatically.
4. **Dossier Synthesis (<2s):** Backend searches your **Telegram history**, **Gmail threads**, and **Notion People CRM**, then Claude compresses it into a crisp 3-line peripheral card:
   * Who they are + company + role
   * Last touchpoint (`Last TG: Oct 12 — "Send API docs"`)
   * Mutual connections & active hook (`Mutual: @maya · Raising Seed`)

### Flow B: 1-Tap Double-Opt-In Warm Intro (**The Killer Read→Write Feature**)
1. After shaking hands and walking away, hold R1 and speak for 4 seconds:
   > *"Intro **Elena** from TonX to **Alex** about Even G2 distribution."*
2. **Claude** drafts a polite, high-signal opt-in ping to Alex and flashes a 2-line confirmation card on your lenses:
   `TG OPT-IN -> @alex: "Want intro to Elena (TonX) re: G2 dist?"`
3. **Single Tap on R1 Ring** (starts 5-second undo bar → fires):
   * **Step 1 (Telegram Bot Interactive Card):** Sends `@alex` a clean message from your Backchannel Telegram Bot with inline buttons: **`[✓ Accept Intro]`** | **`[✕ Not Now]`**.
   * **Step 2 (Notion CRM Write):** Logs a row in your Notion **Warm Intros** DB (`Elena ↔ Alex · Status: Pending Opt-In`).
4. **Automatic Completion (Zero Extra Work from You!):**
   * The moment `@alex` clicks **`[✓ Accept Intro]`** in Telegram, the backend automatically:
     1. Connects `@elena` and `@alex` with a tailored warm intro message (Telegram group/DM or Gmail thread).
     2. Updates the **Notion** row to `Connected ✓`.
     3. Pushes a subtle 1-line confirmation onto your G2 HUD if open (`✓ Intro live: Elena <-> Alex`).

### Flow C: Post-Handshake 1-Tap Follow-Up Stack
1. Walk away and speak: *"Great chat with Elena, send her our deck and suggest coffee Thursday at 11."*
2. Glasses display a 3-item confirmation stack:
   * `[TG] Send warm follow-up + deck link to @elena_tonx`
   * `[NOTION] Save Elena (TonX) + note ("Interested in G2 pilot")`
   * `[GCAL] Hold Thu 11:00 AM (Free ✓)`
3. **Hold R1 (2s)** → executes all three with a 5-second cancel bar.

---

## 4. Even G2 UI & Interaction Design (576 × 288 Monochrome Green)

### Screen 1: Radar Home (Next Up + Pending Intros)
```text
┌───────────────────────┬──────────────────────────────────┐
│ BACKCHANNEL · RADAR   │ NEXT (8m): ALEX CHEN · SEQUOIA   │
│                       │ Last TG: Oct 12 ("send traction")│
│  ● 2 Pending Intros   │ ──────────────────────────────── │
│  ✓ 5 Connected Today  │ > [TAP]   Open Alex Dossier      │
│  (288×144 greyscale   │   [HOLD]  Whisper Name / Action  │
│   status indicator)   │   [SCROLL] Pending Warm Intros   │
└───────────────────────┴──────────────────────────────────┘
```

### Screen 2: Live Contact Dossier (3-Line Peripheral Card)
```text
┌──────────────────────────────────────────────────────────┐
│ ELENA VOLKOVA · TONX (Head of Ecosystem)     [TG ✓ CRM ✓]│
│ ──────────────────────────────────────────────────────── │
│ • Last TG (Nov 2): "Let's sync in Dubai on G2 apps"      │
│ • Mutual: @alexchen, @maya | Open ask: Demo Day slot     │
│ • Note: Prefers Telegram over email                      │
│ [HOLD: Follow-up / Intro]   [TAP: Quick Note] [SWIPE: ✕] │
└──────────────────────────────────────────────────────────┘
```

### Screen 3: 1-Tap Double-Opt-In Warm Intro Confirmation
```text
┌──────────────────────────────────────────────────────────┐
│ DOUBLE-OPT-IN INTRO · PREVIEW                            │
│ ──────────────────────────────────────────────────────── │
│ To: @alexchen (via Telegram Bot)                         │
│ "Intro to Elena (TonX) on G2 distribution? [Yes / No]"   │
│ After Accept -> Auto-connect TG + Log Notion CRM         │
│ [HOLD R1 2s: SEND (5s undo)]            [SWIPE: CANCEL]  │
└──────────────────────────────────────────────────────────┘
```

### Screen 4: 5-Second Safety Undo Overlay
```text
┌──────────────────────────────────────────────────────────┐
│ SENDING IN 4s...                         [██████████░░░] │
│ ──────────────────────────────────────────────────────── │
│ -> TG Bot Opt-In to @alexchen                            │
│ -> Notion CRM: Log "Elena <-> Alex (Pending)"            │
│                                                          │
│                  [ANY SWIPE / TAP = CANCEL]              │
└──────────────────────────────────────────────────────────┘
```

### Control Mapping (G2 Temple + Even R1 Ring)
| Gesture | Radar Home | Contact Dossier | Action Preview | Undo Countdown |
| :--- | :--- | :--- | :--- | :--- |
| **Single Tap** | Open highlighted person/intro | Quick-bookmark contact | Toggle action item | Cancel send immediately |
| **Scroll Up / Down** | Switch between Next Up / Pending Intros / Scan QR | Scroll older touchpoints | Move between queued actions | Cancel send immediately |
| **Long Press (Hold)** | Hold-to-speak lookup or intro command | Hold-to-speak follow-up/intro | Hold 2s → Fire with 5s undo | — |
| **Double Tap** | Exit plugin (`shutDownPageContainer(1)`) | Back to Radar Home | Cancel to Dossier | Cancel send immediately |

---

## 5. System Architecture & Technical Stack

```text
┌───────────────────────────┐       BLE 5.2        ┌──────────────────────────────┐
│   Even Realities G2 + R1  │ ◄──────────────────► │  Even Hub Plugin (WebView)   │
│  576×288 Green Display    │  LVGL Containers +   │  Vite + TypeScript +         │
│  4-Mic 16kHz PCM          │  PCM Audio + Camera  │  @evenrealities/even_hub_sdk │
└───────────────────────────┘                      └──────────────┬───────────────┘
                                                                  │ HTTPS + WSS
                                                                  ▼
┌───────────────────────────┐       Webhook /      ┌──────────────────────────────┐
│  Telegram Mini App + Bot  │ ◄─── Inline Btns ──► │  Backchannel Relay Backend   │
│  • Zero-friction OAuth    │                      │  Node.js (Fastify / Hono)    │
│  • Contact Graph Setup    │                      │  + Postgres / SQLite + WS    │
│  • Double-Opt-In Buttons  │                      └────┬─────────┬──────────┬────┘
└───────────────────────────┘                           │         │          │
                      ┌─────────────────────────────────┘         │          └──────────────────────────┐
                      ▼                                           ▼                                     ▼
        ┌──────────────────────────┐                ┌──────────────────────────┐          ┌──────────────────────────┐
        │   Voice & AI Layer       │                │    Messaging & CRM       │          │   Google Workspace       │
        │ • Deepgram Nova (STT)    │                │ • Telegram Bot API +     │          │ • Gmail API (history +   │
        │ • Claude Sonnet (Intent, │                │   optional GramJS reader │          │   follow-up send/draft)  │
        │   Dossier & Intro Draft) │                │ • Notion API (People +   │          │ • Google Calendar API    │
        │ • Vision OCR (QR/Badge)  │                │   Warm Intros DB)        │          │   (attendee auto-brief)  │
        └──────────────────────────┘                └──────────────────────────┘          └──────────────────────────┘
```

### Why the Telegram Mini App Is an Architectural Superpower
1. **Solves Even Hub WebView OAuth:** Opening Google OAuth inside the Even Hub WebView fails — launching onboarding inside a **Telegram Mini App** (opened from your Backchannel Bot) lets users connect Telegram + Notion + Google Workspace in 30 seconds and gives them a 6-digit pairing code for the glasses.
2. **Qualifies Strongly for Best Telegram Integration (\$1,000):** Uses **all three** Telegram surfaces called out in the rubric — **Telegram Bot** (interactive double-opt-in inline keyboards), **Telegram Mini App** (CRM & auth companion), and **Telegram chats/accounts** (relationship context & intro delivery).

---

## 6. Even Hub SDK Constraints & Mitigations

1. **Foreground-Only Plugin:** When Backchannel is open in your pocket during an event, Beta builds keep the WebSocket alive on locked iOS phones (and auto-reconnect on Android) so when `@alex` accepts a warm intro, your glasses immediately show `✓ Intro Accepted`. If the plugin is closed, the Telegram Bot sends a native Telegram notification mirrored automatically by the Even Realities app.
2. **WebView CORS & Persistence:** All Telegram, Notion, and Google calls go through the CORS-enabled Relay Backend. Active dossiers and pending intros are cached in `bridge.setLocalStorage` for instant cold-start recovery.
3. **Overlay Lifecycle Safety:** Treat `FOREGROUND_EXIT_EVENT` as an OS menu dismissal (never disconnect WebSocket); clean up only on `SYSTEM_EXIT_EVENT` / `ABNORMAL_EXIT_EVENT`, and bind root double-tap to `bridge.shutDownPageContainer(1)`.
4. **Privacy & Safety Defaults:** Never send an intro without explicit **double-opt-in** from the target contact, and enforce a **5-second visual cancel countdown** on every outbound message.

---

## 7. Data Models

```ts
export interface ContactDossier {
  id: string;
  name: string;
  company: string;
  role?: string;
  telegramHandle?: string;
  email?: string;
  lastTouchpoint: string;   // e.g. "TG Nov 2: sync in Dubai"
  mutuals: string[];
  hooks: string[];          // 1–2 concise talking hooks
  notionPageId?: string;
}

export interface WarmIntroRequest {
  id: string;
  requesterUid: string;
  personA: ContactDossier;  // person you just met
  personB: ContactDossier;  // target asked to opt in
  context: string;          // e.g. "Even G2 distribution"
  status: "DRAFT" | "PENDING_OPT_IN" | "CONNECTED" | "DECLINED";
  telegramMessageId?: number;
  notionRowId?: string;
  createdAt: string;
}
```

---

## 8. 4-Day Build Plan (Nov 25 – Nov 29)

* **Day 1 (Nov 25–26): Telegram Bot + Mini App + Even Hub Scaffold**
  * Set up Telegram Bot (`grammY` / `telegraf`) + lightweight Telegram Mini App for connecting Notion & Google Workspace + issuing 6-digit G2 pairing codes.
  * Scaffold Even Hub plugin (`@evenrealities/even_hub_sdk` + simulator) with Radar Home and Contact Dossier screens.
* **Day 2 (Nov 26–27): Cross-App Dossier & Voice Intent Pipeline**
  * Wire G2 16 kHz PCM stream → Deepgram Nova → Claude intent router (`LOOKUP`, `WARM_INTRO`, `FOLLOW_UP`).
  * Implement parallel search across Notion People DB, Gmail threads, Calendar upcoming attendees, and Telegram contact history.
  * Add optional `captureImageFromCamera` QR/badge snap helper.
* **Day 3 (Nov 28): Double-Opt-In Warm Intro State Machine + Undo Bar**
  * Build Telegram Bot interactive opt-in card (`Accept Intro` / `Not Now` callback handlers) → auto-intro delivery → Notion CRM status update → WebSocket push back to glasses.
  * Implement 5-second visual undo bar + follow-up stack (Telegram + Notion + Google Calendar).
* **Day 4 (Nov 29): Polish & 3-Minute Demo Video**
  * Run full end-to-end Demo Day simulation on the Even Hub simulator + live Telegram client + live Notion board side-by-side.
  * Record crisp 3-minute demo: whisper *"Elena from TonX"* → instant dossier → whisper *"Intro Elena to Alex"* → tap R1 → watch real Telegram Bot inline button clicked → watch intro complete + Notion CRM flip to `Connected ✓` live!

---

## 9. Optional Hackathon Bonus: Even Hub API Feature Requests
1. **Quick-launch shortcut from native Telegram notifications** so tapping an incoming Telegram reply opens Backchannel directly on that contact's dossier.
2. **BLE proximity / NFC R1 tap-to-exchange** between two Even G2/R1 wearers at conferences to instantly swap dossiers.
3. **Dashboard widget slot** displaying the next meeting attendee's 1-line hook on head-up tilt.
