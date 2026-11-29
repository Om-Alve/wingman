# Hosting

How to run one relay on your own server for everyone who installs the plugin. People sign up from the plugin's phone page, can connect their own Notion, and get a daily allowance. You pay for the models with your own keys.

On November 29, 2026, I built the image on a Mac with Docker and tested `/health` and a WebSocket connection through Caddy with a local certificate. I also tested backup and restore. I tested the Azure relay over HTTPS through a Cloudflare Tunnel. I uploaded Wingman 0.1.2 to Even Hub as a private build. Public certificate issuance through Caddy and Notion sign-in remain unverified.

## What you need

- A Linux server you control, with Docker Engine and the Compose plugin (`docker compose version` prints a version).
- A domain with an A record that points at the server, such as `wingman.example.com`. Ports 80 and 443 must be open to the internet. Caddy uses them to get the certificate and to serve the relay.
- The model keys: Deepgram for speech, Anthropic for briefs and intents, Exa for research. `.env.example` lists the optional ones, such as the endpoint that writes live cues.
- This repository cloned on the server.

Unverified: if the domain also has an AAAA record and Docker's IPv6 is off, the relay sees every IPv6 client as the same address. Leave the AAAA record out unless you have turned IPv6 on in Docker.

## The environment file

Create `deploy/.env`. Git ignores it. Run `chmod 600 deploy/.env` so only you can read it. Compose passes it to the relay, and reads `PUBLIC_URL` from it for Caddy.

```sh
PUBLIC_URL=https://wingman.example.com

DEEPGRAM_API_KEY=
ANTHROPIC_API_KEY=
EXA_API_KEY=

NOTION_OAUTH_CLIENT_ID=
NOTION_OAUTH_CLIENT_SECRET=
SECRETS_KEY=

DAILY_BRIEFS=20
DAILY_LIVE_MINUTES=120
DAILY_UTTERANCES=300
DAILY_TOTAL_BRIEFS=200
DAILY_TOTAL_LIVE_MINUTES=1200
```

Put a value that contains `$` in single quotes, or Compose reads the `$` as a variable.

| Variable | What it does |
| --- | --- |
| `PUBLIC_URL` | The relay's public https origin. Caddy gets a certificate for its host. Notion sends the browser back to `${PUBLIC_URL}/notion/callback`. |
| Model keys | The same variables as in `.env.example`, which explains each one. A key left out runs a fake instead, and `/health` shows it. |
| `NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET` | From the Notion connection you register below. Set both, with `SECRETS_KEY` and `PUBLIC_URL`, or neither. With neither, the phone page does not offer Connect Notion. |
| `SECRETS_KEY` | 32 random bytes in base64. Print one with `openssl rand -base64 32`. It encrypts each user's Notion tokens in the database. Required with the Notion client id. If you lose it, every user has to connect Notion again. |
| `DAILY_BRIEFS`, `DAILY_LIVE_MINUTES`, `DAILY_UTTERANCES` | Each user's allowance for one day. Defaults are 20, 120, and 300. A day runs from midnight UTC. |
| `DAILY_TOTAL_BRIEFS`, `DAILY_TOTAL_LIVE_MINUTES` | Ceilings for all users together. Unset means no ceiling. Set them, because anyone can sign up and these cap what a day can cost you. The values above are ten users' worth. |
| `TELEGRAM_BOT_TOKEN` | Optional. The bot's token from @BotFather. Needs `PUBLIC_URL`, because Telegram reaches the relay at `${PUBLIC_URL}/telegram/webhook`, which the relay registers when it starts. Users then tap Connect Telegram on the phone page to get their debrief in their own chat. The database then also holds each connected user's chat id. |
| `DEFAULT_TIME_ZONE` | Optional. The container's clock is UTC, so the dates the relay writes to Notion are UTC dates unless you set an IANA zone here. |

Leave these out. They belong to the single-user development setup:

- `WEARER_NAME`.
- `TELEGRAM_CHAT_ID`. It sends the `WEARER_NAME` wearer's debriefs to one chat. Users connect their own chat instead.
- `NOTION_TOKEN` and every `NOTION_*_ID` variable.
- `PORT`, `DATABASE_PATH`, and `DEV_ROUTES`. `deploy/compose.yaml` sets them and overrides the file, so the database stays on its volume and the dev routes stay off.

## Register the Notion connection

Skip this section to run without Notion. Users then type their profile on the phone page.

Unverified, from the Notion developer docs:

1. In Notion, switch to the workspace that should own the connection. It becomes the connection's development workspace and cannot be changed later.
2. Open the developer portal at `https://app.notion.com/developers/connections`. On the Developer connections tab, select New connection.
3. Enter a name. Under Authentication method, choose OAuth.
4. Add the redirect URI `https://wingman.example.com/notion/callback`, with your own domain. It must match `PUBLIC_URL` plus `/notion/callback` exactly.
5. Set Installable in to Any workspace, then select Create connection. This choice cannot be changed later either.
6. On the connection's Configuration tab, choose the capabilities Read content, Update content, and Insert content. The relay needs no comment or user information capabilities.
7. Copy the OAuth client ID and the OAuth client secret from the same tab into `deploy/.env`.
8. Run `openssl rand -base64 32` and put the result in `SECRETS_KEY`.

The connection works without a Marketplace listing and without a review by Notion. Each user picks the pages to share when they connect. If you change the capabilities later, every user has to connect again.

## Start it

Run these from `deploy/`.

1. Build and start with `docker compose up -d --build`. The first run downloads the base images. Caddy gets the certificate when it starts.
2. Check both containers with `docker compose ps`. The relay shows `healthy` within half a minute.
3. Check from outside with `curl https://wingman.example.com/health`. It answers `"ok":true` and lists each adapter as `live` or `fake`. A `fake` means its key is missing.

Read the logs with `docker compose logs -f relay`. At start the relay prints which adapters are live. If a variable is wrong, it prints `[relay] config:` with the variable's name and stops, and Docker starts it again, so a relay that keeps restarting has a line like that in its logs. `docker compose logs caddy` shows certificate problems. Docker keeps the last 50 MB of logs for each container.

Both containers start again after a reboot. Stop them with `docker compose down`. The database and the certificates stay in their volumes. `docker compose down -v` deletes them.

## Behind a Cloudflare Tunnel instead of Caddy

Use this when the domain is on Cloudflare and the server has no ports open to the internet. `deploy/compose.tunnel.yaml` runs the same relay with `cloudflared` in place of Caddy. Cloudflare serves the certificate, so the server needs no A record and no open port.

Run on Nov 29 on an Ubuntu server on Azure: the build, `/health` over https, a sign-up, and a brief over the WebSocket through the tunnel.

1. On a computer where `cloudflared` is logged in to the domain's zone, create the tunnel and its DNS record:

   ```sh
   cloudflared tunnel create wingman-relay
   cloudflared tunnel route dns wingman-relay wingman.example.com
   cloudflared tunnel token wingman-relay
   ```

   Use a name one level under the zone, such as `wingman.example.com`. Cloudflare's free certificate does not cover `relay.wingman.example.com`.
2. On the server, write `deploy/.env` as above, and put the token the last command printed in `deploy/.env.tunnel` as `TUNNEL_TOKEN=...`. Git ignores both. Run `chmod 600` on both.
3. From `deploy/`, run `docker compose -f compose.tunnel.yaml up -d --build`.

Every other command in this guide works the same with `-f compose.tunnel.yaml` after `docker compose`. Without it, Compose reads `compose.yaml` and starts Caddy.

## Update to a new version

```sh
git pull
cd deploy
docker compose up -d --build
```

The relay applies database changes when it starts. The restart ends conversations that are live at that moment, so pick a quiet time. Back up first.

## Back up and restore

The database is one SQLite file, `/data/wingman.db`, in the `relay-data` volume.

Back up while the relay runs, from `deploy/`:

```sh
docker compose exec relay node -e "new (require('node:sqlite').DatabaseSync)('/data/wingman.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp relay:/data/backup.db "wingman-$(date +%F).db"
docker compose exec relay rm /data/backup.db
```

The first command writes a consistent copy inside the volume. Node prints a warning that SQLite is experimental; ignore it. Keep the copies somewhere other than the server.

Keep a copy of `deploy/.env` too, away from the database copies. A restored database is no use for Notion without the `SECRETS_KEY` it was written with.

Restore a copy, from `deploy/`:

```sh
docker compose stop relay
docker compose run --rm -v "$PWD/wingman-2026-11-29.db:/backup.db:ro" relay sh -c "rm -f /data/wingman.db-wal /data/wingman.db-shm && cp /backup.db /data/wingman.db"
docker compose start relay
```

## Build the plugin against the hosted relay

On your own computer, in this repository:

```sh
VITE_RELAY_URL=https://wingman.example.com pnpm --filter @wingman/glasses run pack
```

The pack talks to that origin and nothing else. To move the relay to another domain, pack and upload again.

`docs/phone-setup.md` covers the rest. "Pack the plugin" explains what the pack checks, and "Install the pack" explains the upload to Even Hub. "Set up on the phone" is what each new user does: enter a name, write a few lines about themselves, and optionally connect Notion.

## Telling the wearer's voice from others

Off on a hosted relay as it is built. `VOICE_MODEL_PATH` turns it on, and two things stand in the way: the image holds no model, and its library needs glibc, which the image's Alpine base does not have. With `VOICE_MODEL_PATH` set on the image as it is, the relay exits when it starts.

Tried on Nov 29 on a Mac with Docker: the same `Dockerfile` with `node:22-slim` in place of `node:22-alpine`, and the model from `pnpm --filter @wingman/relay voice:model` mounted into the container, started with the voiceprint on and answered `/health`. Unverified: the health check in the `Dockerfile` calls `wget`, which `node:22-slim` does not have, and nothing was tried on an x86 server.

## What is stored where

- The `relay-data` volume holds the SQLite database: accounts and their paired devices, the profile a user typed, lessons for users without Notion, briefs, a list of recent conversations (who, their company, the goal, the outcome, and when), and each user's usage for the day.
- With `TELEGRAM_BOT_TOKEN` set, the database also holds each connected user's Telegram chat id, and nothing else about their Telegram account.
- The same database holds each user's Notion connection, encrypted with `SECRETS_KEY`: the tokens and the ids of the pages the relay reads and writes.
- A user's debriefs, people, and playbook live in their own Notion workspace, not on the server.
- Audio and conversation transcripts are never written to disk or to the logs. They pass through the relay to the speech and model providers whose keys you set.
- With `VOICE_MODEL_PATH` set, the relay also holds the last minute of each running conversation's sound, and each wearer's voice as numbers, in memory only. A restart forgets both.
- The `caddy-data` volume holds the certificate. Caddy keeps no request log.
