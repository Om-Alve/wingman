# Wingman

Wingman is a goal-driven conversation coach for the Even Realities G2 glasses. Say who is in front of you and what you want from them, and it researches them, briefs you on the lens, cues you during the conversation, and writes down what to do better next time; `spec.md` describes it.

## Try it

1. Put your keys in `.env` at the repository root, using `.env.example` as the guide. A real brief needs `ANTHROPIC_API_KEY`, `EXA_API_KEY`, `NOTION_TOKEN`, and `NOTION_PROFILE_PAGE_ID`. Each one left out runs a fake instead.
2. Run `pnpm install`.
3. Run `pnpm demo`. It starts the relay, the plugin, and the glasses simulator already paired, and lists which adapters are live.
4. In the simulator, press Long Press, say a person, a company, and a goal, such as "Tim Cook from Apple, I want an internship", and press Long Press Release.
5. Scroll through the brief, then click to start a conversation. Press Ctrl-C to stop everything.
6. To have someone to talk to while alone, open the stand-in page the demo prints. Space or a click says the other person's next line through your speakers, and the microphone hears it like a voice in the room. The person and the lines are in `apps/glasses/scripts/stand-in.json`.

On the first screen a click starts a conversation with no brief. Lines that wait there, such as a brief that is ready, are opened by scrolling down to one and clicking.

To run it on real glasses with your phone, follow `docs/phone-setup.md`. To host one relay for many wearers, who sign up from the plugin's phone page and can each connect their own Notion, follow `docs/hosting.md`.

## Layout

| Path | Owns |
| --- | --- |
| `packages/shared` | Domain types, wire protocol, and pure logic shared by every app. |
| `apps/relay` | Node backend: HTTP, WebSocket hub, SQLite, pairing, third-party calls. |
| `apps/glasses` | Even Hub plugin for the G2 lens. |
| `apps/site` | Landing page with a simulator that runs the plugin in the browser. |
| `docs` | Build plan, SDK notes, setup and demo instructions. |

## Commands

- `pnpm install` installs the workspace. Needs Node 22 and pnpm 11.
- `pnpm check` runs lint, typecheck, and tests across every package.
- `pnpm demo` starts the relay, the plugin, and the simulator, paired, for trying the product by voice. `pnpm demo --trace` also writes everything the relay heard, decided, wrote, and showed, with the words, to a file under `apps/glasses/.sim/traces/`, for finding a bug in the coach. The file holds the other person's words, so delete it afterwards.
- `pnpm --filter @wingman/relay voice:model` fetches the model that lets the relay tell your voice from the other person's, and prints the `.env` line that turns it on. The relay learns your voice from each instruction you hold the glasses to say.
- `pnpm --filter @wingman/relay smoke` starts throwaway relays with no keys and walks them as the glasses and a new wearer do.
- The build plan lives in `docs/build-plan.md`; the product spec is `spec.md`.
