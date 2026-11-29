# Lumvi

Self-hosted notes, tasks, projects and a shared clipboard for a small household or team. The interface is in Romanian.

![Detective board](docs/board.jpg)

| Today | Projects with tag filters |
|---|---|
| ![Today](docs/today.jpg) | ![Projects](docs/projects.jpg) |

**Codex on the board**: pick a chip or type a request, watch what it reads, undo in one click.

![Codex](docs/codex.jpg)

**On the phone**

![Mobile](docs/mobile.jpg)

- **Notes and tasks** with two-way Google Calendar sync
- **Projects** with tags and AND/OR filters
- **Detective boards**: cork wall with notes, photos and links, colored strings with a legend
- **Codex on the board**: ask OpenAI Codex to break things down; it reads your project repos read-only and pins the result
- **Clipboard** that empties itself after 2 hours
- Several profiles with separate data, plus shared items; each item can stay on the device or go to the server
- Web/PWA, Android (WebView) and a Linux launcher

## Server

Node 22+, no dependencies (`node:sqlite`).

```sh
npm install && npm run build
LUMVI_PROFILES=Ana,Mihai PORT=8790 node server/server.mjs
```

| Variable | Default | |
|---|---|---|
| `PORT` | 8790 | |
| `LUMVI_PROFILES` | `Ana,Mihai` | profile names, created on start; each sets its password at first login |
| `LUMVI_DATA` | `./data` | SQLite database and settings |
| `CODEX_BIN` | `~/.local/codex/bin/codex` | Codex CLI used by the boards |

The server also serves `web/dist`, so opening `http://<server>:8790/` is enough. It works fine behind a reverse proxy on a sub-path.

**Google Calendar**: put an OAuth client (type "Desktop app") in `data/google-client.json` and connect from the Linux app (loopback redirect).

**Codex**: install the Codex CLI on the server and log in. To let it read your code, copy repos to the server with `node tools/push-repos.mjs <user@server> <data dir>/repos` (list in `tools/projects.json`, see `tools/projects.example.json`).

## Clients

- **Web**: the server URL. For other builds, set default servers in `web/.env.local`: `VITE_LUMVI_SERVERS=http://192.168.1.10:8790` (comma separated, the first that answers wins). They can also be changed in Settings.
- **Android**: `npm run build`, then `cd android && gradle assembleRelease`.

## Jarvis (optional)

A personal assistant tab, enabled for one profile with `JARVIS_OWNER=<profile id>` in the server env.

- **Chat** runs Claude Code on a machine of your choice. Start a runner there: `JARVIS_URL=http://host/lumvi JARVIS_KEY=$(cat data/jarvis-runner.key) node tools/jarvis-runner.mjs laptop|server`.
- **WhatsApp** (`JARVIS_WA=1`, unofficial linked device via Baileys): reads only the chats you tick. A local Ollama model (`OLLAMA_URL`, default model `qwen3:4b-instruct`) drops chit-chat; the rest goes to Codex in batches, which adds appointments and tasks. A chat marked trusted can ask for changes on the sites you list, and Jarvis replies in that chat when done. Message text is never written to disk.
- **Urgent alerts** ring the Android app like an incoming call, following the phone's ring, vibrate or silent mode.
- **Linux**: `sh linux/install.sh` installs the `lumvi` command and a menu entry (Chrome/Chromium app window).

Projects can be imported from your git repos with `node tools/import-projects.mjs <server> <profile> <password>`.

Tests: `npm test`.

## License

MIT
