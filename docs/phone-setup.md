# Phone setup

How to run the glasses plugin on a phone and a real G2. The plugin ran on a real G2 through the Even Realities app on November 29, 2026. Steps still marked unverified come from the Even Hub docs and CLI help, not from a device.

## What you need

- The Even Realities App, version 2.2.10 or later. That is the floor `evenhub pack` stamps for SDK 0.0.16.
- G2 glasses paired in the app (Devices, Add device) with current firmware.
- Developer Mode. Sign in once at hub.evenrealities.com with the same account, then force-quit and reopen the app. A developer section with Scan QR appears in the Even Hub tab.
- A relay the phone can reach over HTTPS: a hosted one (`docs/hosting.md`), or your own machine through a tunnel such as `cloudflared tunnel --url http://localhost:8787`. Put its URL in the root `.env` as `VITE_RELAY_URL`.
- The phone and this computer on the same Wi-Fi, for dev builds only. Guest and office networks often block traffic between devices.

## Load a dev build with the QR

1. Start Vite on the LAN: `pnpm --filter @wingman/glasses dev --host`.
2. In a second terminal, print the QR: `pnpm --filter @wingman/glasses qr`. It uses this machine's LAN address and port 5173. Pass `--port` or `--ip` to change them.
3. In the Even Hub tab, tap Scan QR and point the phone at the terminal.

Edits reload on the glasses while the dev server runs. Locking the phone ends the session; scan the QR again. Unverified: whether the network whitelist applies to a dev server URL, and whether a dev build can reach a relay on `localhost`. Build with the HTTPS relay URL as `VITE_RELAY_URL`.

## Pack the plugin

```sh
pnpm --filter @wingman/glasses run pack
```

This writes `apps/glasses/app.json`, builds `dist/`, scans it for secrets, and writes `apps/glasses/wingman.ehpk`. Use `run pack`: plain `pnpm pack` is pnpm's own tarball command.

- `app.json` is generated output and git-ignored. Do not edit it; change `scripts/manifest.mjs` instead. Its network whitelist holds the origin of `VITE_RELAY_URL` and nothing else, so a pack only talks to the relay it was built against.
- The pack fails with exit 2 when `VITE_RELAY_URL` is missing or not HTTPS. `pack:dev` allows both and whitelists `http://localhost:8787` when the variable is missing. A dev pack cannot reach a relay from a phone.
- The pack fails when `dist/` contains the value of any variable in the root `.env` whose name ends in `KEY`, `TOKEN`, or `SECRET`. It prints the variable name. Anyone can unpack an `.ehpk`.
- `pnpm --filter @wingman/glasses manifest` writes `app.json` alone.

## Install the pack

Wingman 0.1.2 was uploaded to Even Hub as a private build.

1. Upload `wingman.ehpk` in the developer portal (your project, Builds tab), or run `evenhub login` once and then `evenhub upload wingman.ehpk -m "What changed"` from `apps/glasses`. A new app needs `evenhub create` first.
2. On the phone, open the Even Hub tab, then Me, Apps, Private builds, and tap Install.
3. Launch it from the phone app. Only beta and published builds appear in the glasses menu.

The app asks for the microphone permission the first time it uses it.

## Set up on the phone

The plugin talks to the relay it was built against, `VITE_RELAY_URL`. There is no address or code to type.

1. Open the plugin's phone page in the Even app.
2. Tap Get started. Your name is filled in from your Even account, and you can change it first. The relay makes your account, and the glasses connect.
3. Under Your account, write a few lines in About you: who you are, what you do, what you have built, what you want. Briefs and cues are grounded in it. Tap Save.
4. Optional: tap Connect Notion. Notion opens in the browser; allow access, then come back to the Even app. Wingman makes a page named Wingman in your Notion with About me, Playbook, Conversations, and People inside, and reads your profile from About me from then on. The button shows only when the relay has Notion sign-in set up; see `docs/hosting.md`.

The account lives on this phone. Sign out of this phone forgets it, and it cannot be moved to another phone yet.

Unverified: how the Even app shows the plugin's phone page, and whether its WebView opens Notion in the browser. If it does not, the page shows the link to tap or copy.

## What the simulator cannot test

- Real glyph coverage. The simulator font is not the glasses font, so check every screen on the lens.
- Real tap events. Ring and temple timing, double taps, and long presses that the system claims for its menu.
- Permission prompts, locking the phone, and Wi-Fi drops.
