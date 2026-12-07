# Alethe friends server

Small FastAPI + SQLite service behind the **Friends** button in this fork of Alethe: GitHub sign-in
(device flow), friend requests, presence and chat.

## What it keeps

- **SQLite:** each person's GitHub id, login, name and avatar URL; SHA-256 hashes of session tokens
  (90 days); friendships; chat messages.
- **Memory only:** who is online and the presence they publish (shared project names, open agents and
  their state, token totals). It disappears when the person goes offline.
- **Never:** GitHub access tokens (used once to read the profile, then dropped), code, folders,
  prompts, conversations, skills, MCP servers or anything else from the machine.

## Run

```sh
python3 -m venv venv && venv/bin/pip install -r requirements.txt
GITHUB_CLIENT_ID=<client id> FRIENDS_DB=data/friends.db venv/bin/uvicorn main:app --port 8795
```

`GITHUB_CLIENT_ID` is the Client ID of a GitHub OAuth App with **Device Flow** enabled. No client
secret is needed. Tests: `venv/bin/pip install pytest && venv/bin/python -m pytest tests`.

## Deploy (as running at alethe.nextprospect.com.br)

- Code in `/opt/alethe-friends`, `.env` with `GITHUB_CLIENT_ID=...`, data in `/opt/alethe-friends/data`.
- `alethe-friends.service` (systemd, user `alethe-friends`) listens on `172.20.0.1:8795`; ufw allows
  `8795/tcp` from `172.20.0.0/16` only.
- nginx proxies `/api/` and `/ws` (with `Upgrade`) over HTTPS; everything else is 404.

The app points at the server in `src/lib/friends/api.ts` (`FRIENDS_SERVER`, `FRIENDS_SOCKET`) and the
same host must be in the CSP `connect-src` of `src-tauri/tauri.conf.json`.
