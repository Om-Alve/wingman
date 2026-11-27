# Phone setup

How to run the glasses plugin on a phone and a real G2. Nothing below has been tried on a real phone yet. Steps marked unverified come from the Even Hub docs and CLI help, not from a device.

## What you need

- The Even Realities App, version 2.2.10 or later. That is the floor `evenhub pack` stamps for SDK 0.0.16.
- G2 glasses paired in the app (Devices, Add device) with current firmware.
- Developer Mode. Sign in once at hub.evenrealities.com with the same account, then force-quit and reopen the app. A developer section with Scan QR appears in the Even Hub tab.
- A relay the phone can reach over HTTPS, such as `cloudflared tunnel --url http://localhost:8787`. Put its URL in the root `.env` as `VITE_RELAY_URL`.
- The phone and this computer on the same Wi-Fi, for dev builds only. Guest and office networks often block traffic between devices.

## Load a dev build with the QR

1. Start Vite on the LAN: `pnpm --filter @backchannel/glasses dev --host`.
2. In a second terminal, print the QR: `pnpm --filter @backchannel/glasses qr`. It uses this machine's LAN address and port 5173. Pass `--port` or `--ip` to change them.
3. In the Even Hub tab, tap Scan QR and point the phone at the terminal.

Edits reload on the glasses while the dev server runs. Locking the phone ends the session; scan the QR again. Unverified: whether the network whitelist applies to a dev server URL, and whether a dev build can reach a relay on `localhost`. Use the HTTPS relay URL when you pair.

## Pack the plugin

```sh
pnpm --filter @backchannel/glasses run pack
```

This writes `apps/glasses/app.json`, builds `dist/`, scans it for secrets, and writes `apps/glasses/backchannel.ehpk`. Use `run pack`: plain `pnpm pack` is pnpm's own tarball command.

- `app.json` is generated output and git-ignored. Do not edit it; change `scripts/manifest.mjs` instead. Its network whitelist holds the origin of `VITE_RELAY_URL` and nothing else, so a pack only talks to the relay it was built against.
- The pack fails with exit 2 when `VITE_RELAY_URL` is missing or not HTTPS. `pack:dev` allows both and whitelists `http://localhost:8787` when the variable is missing. A dev pack cannot reach a relay from a phone.
- The pack fails when `dist/` contains the value of any variable in the root `.env` whose name ends in `KEY`, `TOKEN`, or `SECRET`. It prints the variable name. Anyone can unpack an `.ehpk`.
- `pnpm --filter @backchannel/glasses manifest` writes `app.json` alone.

## Install the pack

Unverified. Per the Even Hub private testing docs:

1. Upload `backchannel.ehpk` in the developer portal (your project, Builds tab), or run `evenhub login` once and then `evenhub upload backchannel.ehpk -m "What changed"` from `apps/glasses`. A new app needs `evenhub create` first.
2. On the phone, open the Even Hub tab, then Me, Apps, Private builds, and tap Install.
3. Launch it from the phone app. Only beta and published builds appear in the glasses menu.

The app asks for the microphone permission the first time it uses it.

## Pair with the relay

The relay serves one wearer, named by `WEARER_NAME`.

1. Set `PAIRING_SECRET` in the repository root `.env` on the machine that runs the relay, and on the machine you pair from if it is another one. Use the same value on both. Restart the relay so it reads the secret.
2. Run `pnpm --filter @backchannel/relay pair -- --url https://your-relay.example`. It prints a 6-digit code, when the code expires (after 10 minutes), and the relay URL. Without `--url` it asks `http://localhost:8787`.
3. On the plugin's phone page, enter the relay's HTTPS URL and the code, then tap Pair. The URL must match the origin the pack whitelists.
4. The status line reads "Paired with" and the relay URL. Pairing is stored on the phone; Unpair forgets it.

Unverified: how the Even app shows the plugin's phone page.

## What the simulator cannot test

- Real glyph coverage. The simulator font is not the glasses font, so check every screen on the lens.
- Real tap events. Ring and temple timing, double taps, and long presses that the system claims for its menu.
- Permission prompts, locking the phone, and Wi-Fi drops.
