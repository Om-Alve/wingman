# Wingman

![Wingman](docs/img/wingman-lockup.png)

Wingman is a conversation coach for Even Realities G2 glasses. You say who is in front of you and what you want from them. It researches the person, shows you a brief on the lens, suggests lines while you talk, and afterwards writes down what to do better next time.

- [Online demo](https://wingman.omalve.com/)
- Demo video: https://youtu.be/WuJDaIuqiF4
- DoraHacks submission: https://dorahacks.io/build/52557
- Tested on real hardware: I ran it on G2 glasses on November 29, 2026, as well as in the Even Hub simulator.

I built this for the [Even Realities Heads Up Hackathon](https://dorahacks.io/hackathon/even-realities/), in Track 04, AI Assistants & Work. It uses Claude and Notion from the track's listed services, with Deepgram for speech and Exa and the X API for public research. Work started on November 25, 2026, the date of the first commit.

## How it works

1. Hold on the ring or glasses and say a person, a company and a goal, such as "Tim Cook from Apple, I want an internship."
2. The relay reads your profile and your playbook of past lessons from Notion, and researches the person on the public web through Exa and the X API. Each source is optional; a missing one makes the brief thinner.
3. Claude writes a brief for you and this goal. The lens shows it as a few short pages: who they are, what they said recently, your angle, what to say first, and what to avoid.
4. Tap to start the conversation. The glasses stream the microphone, speech-to-text splits the turns, and after the other person speaks the relay decides whether a line would help. If it would, the lens shows one short line. Silence is a valid answer.
5. Double tap to end. Claude writes a debrief: the outcome, what went well, what to do differently, and the next step. The lens lists the Notion writes it will make (the conversation page, the person's page, and new playbook lessons) and, once you connect Telegram, a debrief message to your own Telegram chat. You can switch any of them off before a 5-second undo runs out.

The next brief reads those lessons, so the advice follows how you actually do. [`spec.md`](spec.md) describes the product in full.

```text
G2 glasses and R1 ring
   | BLE
Even Hub plugin (apps/glasses): the lens, and a phone page for pairing and sign-up
   | HTTPS and WebSocket
Relay (apps/relay): pairing, SQLite, every third-party call
   +-- Notion      profile, playbook, people, conversations
   +-- Exa, X API  public research on the person
   +-- Claude      intents, briefs, cues, debriefs
   +-- Deepgram    streaming speech-to-text
   +-- Telegram    optional debrief message to your own chat
```

Every outside service sits behind a port with a fake and a live adapter. A key left out of `.env` runs the fake, so the whole loop works offline.

## On the lens

These are screenshots from the Even Hub simulator. The plugin is playing its built-in sample conversation, so the person and the lines are sample data.

| Researching the person | A brief page |
| --- | --- |
| ![The lens lists each research source as it finishes](docs/img/lens-researching.png) | ![A brief page with your angle on the person](docs/img/lens-brief.png) |

| A live cue | The debrief |
| --- | --- |
| ![The lens shows one line to say, above the question it answers](docs/img/lens-cue.png) | ![A debrief page with what went well and what to do differently](docs/img/lens-debrief.png) |

## Try it

You need Node 22 or later and pnpm 11.24.0.

```
pnpm install
cp .env.example .env   # optional: every key left out runs a fake
pnpm check             # lint, typecheck and tests across every package
pnpm demo              # relay, plugin and Even Hub simulator, already paired
```

`pnpm demo` lists which adapters are live. In the simulator:

1. Press Long Press, say a person, a company and a goal, and press Long Press Release.
2. Scroll through the brief, then click to start a conversation.
3. To have someone to talk to while alone, open the stand-in page the demo prints. Space or a click says the other person's next line through your speakers, and the microphone hears it. The person and the lines are in `apps/glasses/scripts/stand-in.json`.

On the first screen a click starts a conversation with no brief. `pnpm demo --trace` also writes everything the relay heard, decided and showed to a file under `apps/glasses/.sim/traces/`. The file holds the other person's words, so delete it afterwards.

A real brief needs `ANTHROPIC_API_KEY`, `EXA_API_KEY`, `NOTION_TOKEN` and `NOTION_PROFILE_PAGE_ID`. [Demo script](docs/demo-script.md) walks through a three-minute run with live keys.

## On your glasses

Wingman has been run on real G2 glasses, not only in the simulator. [Phone setup](docs/phone-setup.md) covers running the plugin on real glasses through the Even Realities app. [Hosting](docs/hosting.md) covers running one relay for many wearers with Docker and Caddy (`deploy/`); wearers sign up from the plugin's phone page and can connect their own Notion.

## Configuration

Every variable the relay reads is in [`.env.example`](.env.example), with what it does and what happens when it is unset. Keys live in `.env`, which git ignores.

To send debriefs to Telegram, create a bot with @BotFather and put its token in `.env` as `TELEGRAM_BOT_TOKEN`. A hosted relay also needs `PUBLIC_URL`: the relay registers `PUBLIC_URL/telegram/webhook` with Telegram when it starts. Each wearer then taps Connect Telegram on the phone page and presses Start in the bot's chat. The link carries a one-time code that expires after 10 minutes, so the relay knows the chat belongs to that wearer. The same page disconnects it. For local development, `TELEGRAM_CHAT_ID` sends the `WEARER_NAME` wearer's debriefs to that chat without connecting. The relay calls the Bot API directly.

`pnpm --filter @wingman/relay voice:model` fetches an optional speaker verification model that lets the relay tell your voice from the other person's, and prints the `.env` line that turns it on.

## Privacy

The app listens to a person who has not agreed to it, so it keeps as little as it can.

- It stores no audio. With the voice model on, the relay holds the last minute of sound in memory during a conversation and keeps only your voice, as numbers.
- The transcript stays in memory and reaches Notion only if you leave that write on in the debrief.
- With Telegram connected, the recap, what went well, what to do differently, and the follow-ups reach Telegram's servers if you leave that write on. They go only to the chat you connected. The transcript and the playbook lessons never go to Telegram. The relay stores your Telegram chat id and nothing else about your Telegram account.
- Research uses only public pages and public posts.
- Nothing is written without the preview and the 5-second undo.

## Testing

`pnpm check` runs Biome, the TypeScript checks and the Vitest suites in every package, with no keys or network. The relay also has smoke scripts and evals that call live services; see the `scripts` in `apps/relay/package.json` and the comments in `.env.example`.

## Layout

| Path | Owns |
| --- | --- |
| `packages/shared` | Domain types, the wire protocol and pure logic shared by every app. |
| `apps/relay` | Node backend: HTTP, WebSocket hub, SQLite, pairing, third-party calls. |
| `apps/glasses` | Even Hub plugin for the G2 lens, and the simulator scripts. |
| `apps/site` | Landing page with a simulator that runs the plugin in the browser. |
| `deploy` | Docker Compose and Caddy files for a hosted relay. |
| `docs` | Setup, hosting, demo script, Even Hub SDK notes, UI principles, the build plan and the decisions log. |

## Docs

- [Phone setup](docs/phone-setup.md): the plugin on real glasses.
- [Hosting](docs/hosting.md): one relay for many wearers.
- [Demo script](docs/demo-script.md): a three-minute run with live keys.
- [Even Hub SDK notes](docs/even-hub-sdk-notes.md): what I learned about the SDK and the simulator.
- [UI principles](docs/ui-principles.md): how the lens is laid out.
- [Build plan](docs/build-plan.md) and [decisions log](docs/decisions.tsv): how it was built.

## License

[MIT](LICENSE)
