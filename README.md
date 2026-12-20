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
- **Clients**: every business Gmail in one list, what nobody answered first, with prepared replies and a phone notification when a client writes
- Several profiles with separate data, plus shared items; each item can stay on the device or go to the server
- Web/PWA, Android (WebView) and a Linux launcher

## Server

Node 22+ (`node:sqlite`). The core has no dependencies; Gmail and WhatsApp use the optional ones.

```sh
npm install && npm run build
LUMVI_PROFILES=Ana,Mihai PORT=8790 node server/server.mjs
```

| Variable | Default | |
|---|---|---|
| `PORT` | 8790 | |
| `LUMVI_PROFILES` | `Ana,Mihai` | profile names, created on start; each sets its password at first login, with the code shown in the server log and in the owner's Settings |
| `LUMVI_PUBLIC` | | by default only the local network and Tailscale are answered; `1` lifts that |
| `LUMVI_DATA` | `./data` | SQLite database and settings |
| `CODEX_BIN` | `~/.local/codex/bin/codex` | Codex CLI used by the boards |

The server also serves `web/dist`, so opening `http://<server>:8790/` is enough. It works fine behind a reverse proxy on a sub-path.

**Access**: passwords need 10 characters, a session ends after 30 days without use, and Settings can log out the other devices. Forgotten password: `node tools/parola.mjs <profile>` on the server prints a new first-login code; the data stays.

**Google Calendar**: put an OAuth client (type "Desktop app") in `data/google-client.json` and connect from the Linux app (loopback redirect).

**Codex**: install the Codex CLI on the server and log in. To let it read your code, copy repos to the server with `node tools/push-repos.mjs <user@server> <data dir>/repos` (list in `tools/projects.json`, see `tools/projects.example.json`).

## Clients

- **Web**: the server URL. For other builds, set default servers in `web/.env.local`: `VITE_LUMVI_SERVERS=http://192.168.1.10:8790` (comma separated, the first that answers wins). They can also be changed in Settings.
- **Android**: `npm run build`, then `cd android && gradle assembleRelease`.

## Clients (optional)

A tab for the `JARVIS_OWNER` profile that watches several Gmail inboxes over IMAP. Needs `npm install` on the server (imapflow, nodemailer) and Claude Code logged in there (`CLAUDE_BIN`, default `~/.npm-global/bin/claude`).

- **Add an account**: turn on [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification), create an [app password](https://myaccount.google.com/apppasswords) and paste it in Clienți > Adrese și reguli. Changing the Google password revokes it; the app then says so and asks for a new one.
- **Categories** decide what happens: only notify, prepare a reply for approval, or answer alone. Nothing starts on automatic. An automatic reply uses only the facts you wrote for that business, goes only to the sender, once a day per conversation and 20 a day per account, never to newsletters or no-reply addresses. Anything missing becomes a draft. One switch stops them all.
- **Isolation**: mail is untrusted. The model that reads it runs with no tools, no files, no MCP and a fixed output schema, and the run is thrown away if any tool shows up. When sorting fails the message is shown as a possible client.
- **Nothing is deleted** in Gmail: mark read, archive, label and send are the only changes. Locally, client conversations stay 90 days after the last message (longer while waiting for an answer), everything else 30 days with the first 300 characters.
- **Phone**: a normal notification that opens the conversation, quiet from 22:00 to 8:00, one reminder after 24 hours, and a notice when an account or the server can't be reached.

`tools/fake-gmail.mjs` is a small IMAP and SMTP mailbox for tests and development (`LUMVI_IMAP`, `LUMVI_SMTP`).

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
