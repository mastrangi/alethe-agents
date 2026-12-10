"""Alethe friends server: GitHub sign-in, friend lists, presence and chat.

What it stores (SQLite): GitHub id/login/name/avatar of each person, hashed session tokens,
friendships and chat messages. What it never stores: presence snapshots (projects, open agents,
token totals live in memory only, for as long as the person is online), GitHub access tokens
(used once to read the profile, then dropped), or anything from the person's machine beyond what
the app chose to publish.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import contextmanager
from typing import Any

import httpx
from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

GITHUB_CLIENT_ID = os.environ.get("GITHUB_CLIENT_ID", "")
DB_PATH = os.environ.get("FRIENDS_DB", "data/friends.db")
# Chat attachments live next to the database unless told otherwise.
FILES_DIR = os.environ.get("FRIENDS_FILES", "")
GITHUB_API = os.environ.get("GITHUB_API", "https://api.github.com")
GITHUB_WEB = os.environ.get("GITHUB_WEB", "https://github.com")

SESSION_TTL_S = 90 * 24 * 3600
MAX_CHAT_CHARS = 4000
MAX_PRESENCE_BYTES = 32 * 1024
LISTENING_URI = re.compile(r"spotify:track:[A-Za-z0-9]{1,40}")
MAX_FRAME_BYTES = 64 * 1024
MAX_FRIENDS = 500
HISTORY_PAGE = 50
# Per connection: at most this many frames in the sliding window.
RATE_WINDOW_S = 10
RATE_MAX_FRAMES = 40
LOGIN_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
MAX_FILE_BYTES = 25 * 1024 * 1024
# Everything one person has uploaded, kept until the chat is gone.
MAX_USER_FILES_BYTES = 1024 * 1024 * 1024
MAX_FILE_NAME = 120
MAX_STATUS_TEXT = 80
FILE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{20,64}$")
# Types the app shows inline; anything else is offered as a download.
INLINE_KINDS = ("image/", "audio/", "video/")

app = FastAPI(title="Alethe friends", docs_url=None, redoc_url=None, openapi_url=None)
# The app's webview is a cross-origin caller: its JSON POSTs send a preflight first. Only the app's
# own origins (macOS/Linux, Windows, `npm run tauri dev`) are allowed; sign-in uses a bearer token, no
# cookies, so credentials stay off.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"],
    allow_origin_regex=r"^http://localhost:\d+$",
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type", "X-File-Name"],
    expose_headers=["Content-Disposition"],
    max_age=86400,
)


# ---------------------------------------------------------------- storage


def _connect() -> sqlite3.Connection:
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    conn = sqlite3.connect(DB_PATH, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  github_id INTEGER UNIQUE NOT NULL,
  login TEXT NOT NULL,
  login_lower TEXT UNIQUE NOT NULL,
  name TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
-- One row per pair, user_a < user_b. status: pending | accepted.
CREATE TABLE IF NOT EXISTS friendships (
  user_a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  requested_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_a, user_b)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS messages_pair ON messages (sender, recipient, id);
-- An upload belongs to one chat (owner -> recipient) and to at most one message.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  message_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS files_owner ON files (owner);
CREATE INDEX IF NOT EXISTS messages_unread ON messages (recipient, read_at);
"""


class Store:
    def __init__(self, path: str | None = None) -> None:
        global DB_PATH
        if path:
            DB_PATH = path
        self.conn = _connect()
        self.conn.executescript(SCHEMA)
        columns = {r["name"] for r in self.conn.execute("PRAGMA table_info(messages)")}
        if "file_id" not in columns:
            self.conn.execute("ALTER TABLE messages ADD COLUMN file_id TEXT")
        self.files_dir = FILES_DIR or os.path.join(os.path.dirname(DB_PATH) or ".", "files")
        os.makedirs(self.files_dir, exist_ok=True)

    @contextmanager
    def tx(self):
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            yield self.conn
            self.conn.execute("COMMIT")
        except Exception:
            self.conn.execute("ROLLBACK")
            raise

    # users / sessions
    def upsert_user(self, gh: dict[str, Any]) -> sqlite3.Row:
        now = int(time.time())
        login = str(gh["login"])
        with self.tx() as c:
            c.execute(
                """INSERT INTO users (github_id, login, login_lower, name, avatar_url, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(github_id) DO UPDATE SET
                     login=excluded.login, login_lower=excluded.login_lower,
                     name=excluded.name, avatar_url=excluded.avatar_url""",
                (int(gh["id"]), login, login.lower(), gh.get("name"), gh.get("avatar_url"), now),
            )
        return self.conn.execute("SELECT * FROM users WHERE github_id=?", (int(gh["id"]),)).fetchone()

    def create_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        self.conn.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (_hash(token), user_id, now, now + SESSION_TTL_S),
        )
        return token

    def user_for_token(self, token: str) -> sqlite3.Row | None:
        if not token or len(token) > 200:
            return None
        row = self.conn.execute(
            """SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash=? AND s.expires_at > ?""",
            (_hash(token), int(time.time())),
        ).fetchone()
        return row

    def delete_session(self, token: str) -> None:
        self.conn.execute("DELETE FROM sessions WHERE token_hash=?", (_hash(token),))

    def touch(self, user_id: int) -> None:
        self.conn.execute("UPDATE users SET last_seen=? WHERE id=?", (int(time.time()), user_id))

    def user_by_login(self, login: str) -> sqlite3.Row | None:
        return self.conn.execute(
            "SELECT * FROM users WHERE login_lower=?", (login.lower(),)
        ).fetchone()

    def user_by_id(self, user_id: int) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()

    # friendships
    def relation(self, a: int, b: int) -> sqlite3.Row | None:
        lo, hi = sorted((a, b))
        return self.conn.execute(
            "SELECT * FROM friendships WHERE user_a=? AND user_b=?", (lo, hi)
        ).fetchone()

    def request(self, me: int, other: int) -> str:
        """Returns 'requested', 'accepted' (they had asked first) or 'exists'."""
        lo, hi = sorted((me, other))
        with self.tx() as c:
            row = c.execute(
                "SELECT * FROM friendships WHERE user_a=? AND user_b=?", (lo, hi)
            ).fetchone()
            if row is None:
                c.execute(
                    "INSERT INTO friendships VALUES (?, ?, 'pending', ?, ?)",
                    (lo, hi, me, int(time.time())),
                )
                return "requested"
            if row["status"] == "pending" and row["requested_by"] != me:
                c.execute(
                    "UPDATE friendships SET status='accepted' WHERE user_a=? AND user_b=?",
                    (lo, hi),
                )
                return "accepted"
            return "exists"

    def respond(self, me: int, other: int, accept: bool) -> bool:
        lo, hi = sorted((me, other))
        row = self.relation(me, other)
        if row is None or row["status"] != "pending" or row["requested_by"] == me:
            return False
        if accept:
            self.conn.execute(
                "UPDATE friendships SET status='accepted' WHERE user_a=? AND user_b=?", (lo, hi)
            )
        else:
            self.conn.execute("DELETE FROM friendships WHERE user_a=? AND user_b=?", (lo, hi))
        return True

    def remove(self, me: int, other: int) -> bool:
        lo, hi = sorted((me, other))
        cur = self.conn.execute("DELETE FROM friendships WHERE user_a=? AND user_b=?", (lo, hi))
        return cur.rowcount > 0

    def friend_ids(self, me: int) -> list[int]:
        rows = self.conn.execute(
            """SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END AS other
               FROM friendships WHERE (user_a=? OR user_b=?) AND status='accepted'""",
            (me, me, me),
        ).fetchall()
        return [r["other"] for r in rows]

    def pending(self, me: int) -> tuple[list[int], list[int]]:
        rows = self.conn.execute(
            """SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END AS other, requested_by
               FROM friendships WHERE (user_a=? OR user_b=?) AND status='pending'""",
            (me, me, me),
        ).fetchall()
        incoming = [r["other"] for r in rows if r["requested_by"] != me]
        outgoing = [r["other"] for r in rows if r["requested_by"] == me]
        return incoming, outgoing

    def are_friends(self, a: int, b: int) -> bool:
        row = self.relation(a, b)
        return bool(row and row["status"] == "accepted")

    # messages
    def add_message(
        self, sender: int, recipient: int, body: str, file_id: str | None = None
    ) -> sqlite3.Row:
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO messages (sender, recipient, body, created_at, file_id) VALUES (?, ?, ?, ?, ?)",
                (sender, recipient, body, int(time.time() * 1000), file_id),
            )
            if file_id:
                c.execute("UPDATE files SET message_id=? WHERE id=?", (cur.lastrowid, file_id))
        return self.conn.execute("SELECT * FROM messages WHERE id=?", (cur.lastrowid,)).fetchone()

    # files
    def file_path(self, file_id: str) -> str:
        return os.path.join(self.files_dir, file_id)

    def bytes_used(self, owner: int) -> int:
        row = self.conn.execute(
            "SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE owner=?", (owner,)
        ).fetchone()
        return int(row["n"])

    def add_file(
        self, file_id: str, owner: int, recipient: int, name: str, mime: str, size: int
    ) -> sqlite3.Row:
        self.conn.execute(
            "INSERT INTO files (id, owner, recipient, name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (file_id, owner, recipient, name, mime, size, int(time.time() * 1000)),
        )
        return self.get_file(file_id)

    def get_file(self, file_id: str) -> sqlite3.Row | None:
        return self.conn.execute("SELECT * FROM files WHERE id=?", (file_id,)).fetchone()

    def history(self, me: int, other: int, before: int | None) -> list[sqlite3.Row]:
        before = before if before and before > 0 else 2**62
        rows = self.conn.execute(
            """SELECT * FROM messages
               WHERE ((sender=? AND recipient=?) OR (sender=? AND recipient=?)) AND id < ?
               ORDER BY id DESC LIMIT ?""",
            (me, other, other, me, before, HISTORY_PAGE),
        ).fetchall()
        return list(reversed(rows))

    def mark_read(self, me: int, other: int) -> None:
        self.conn.execute(
            "UPDATE messages SET read_at=? WHERE recipient=? AND sender=? AND read_at IS NULL",
            (int(time.time() * 1000), me, other),
        )

    def unread_counts(self, me: int) -> dict[int, int]:
        rows = self.conn.execute(
            """SELECT sender, COUNT(*) AS n FROM messages
               WHERE recipient=? AND read_at IS NULL GROUP BY sender""",
            (me,),
        ).fetchall()
        return {r["sender"]: r["n"] for r in rows}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


store: Store | None = None


def get_store() -> Store:
    global store
    if store is None:
        store = Store()
    return store


# ---------------------------------------------------------------- live state


class Hub:
    """Online connections and the presence each person published (memory only)."""

    def __init__(self) -> None:
        self.sockets: dict[int, set[WebSocket]] = defaultdict(set)
        self.presence: dict[int, dict[str, Any]] = {}
        # What each person last showed before going offline, so friends see where they left off.
        # Memory only: gone on restart, and never kept for someone who looked offline.
        self.last: dict[int, dict[str, Any]] = {}

    def online(self, user_id: int) -> bool:
        return bool(self.sockets.get(user_id))

    async def send(self, user_id: int, payload: dict[str, Any]) -> None:
        text = json.dumps(payload, ensure_ascii=False)
        for ws in list(self.sockets.get(user_id, ())):
            try:
                await ws.send_text(text)
            except Exception:
                self.sockets[user_id].discard(ws)


hub = Hub()


def user_lite(row: sqlite3.Row) -> dict[str, Any]:
    return {"login": row["login"], "name": row["name"], "avatarUrl": row["avatar_url"]}


def visible_online(user_id: int) -> bool:
    """Online as friends see it: someone who chose to look offline stays offline."""
    return hub.online(user_id) and (hub.presence.get(user_id) or {}).get("status") != "invisible"


def friend_view(row: sqlite3.Row) -> dict[str, Any]:
    online = visible_online(row["id"])
    return {
        **user_lite(row),
        "online": online,
        "lastSeen": (row["last_seen"] or 0) * 1000,
        "presence": hub.presence.get(row["id"]) if online else None,
        "lastPresence": None if online else hub.last.get(row["id"]),
    }


def message_view(row: sqlite3.Row, s: Store) -> dict[str, Any]:
    sender = s.user_by_id(row["sender"])
    recipient = s.user_by_id(row["recipient"])
    return {
        "id": row["id"],
        "from": sender["login"] if sender else None,
        "to": recipient["login"] if recipient else None,
        "text": row["body"],
        "createdAt": row["created_at"],
        "file": file_view(s.get_file(row["file_id"])) if row["file_id"] else None,
    }


def file_view(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {"id": row["id"], "name": row["name"], "mime": row["mime"], "size": row["size"]}


async def notify_friends(user_id: int) -> None:
    s = get_store()
    me = s.user_by_id(user_id)
    if me is None:
        return
    view = friend_view(me)
    for fid in s.friend_ids(user_id):
        await hub.send(fid, {"type": "friend_update", "friend": view})


# ---------------------------------------------------------------- presence validation


def clean_presence(raw: Any) -> dict[str, Any] | None:
    """Keeps only the fields the app is meant to publish, with bounded sizes."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    projects = raw.get("projects")
    if isinstance(projects, list):
        cleaned = []
        for p in projects[:50]:
            if not isinstance(p, dict) or not isinstance(p.get("name"), str):
                continue
            agents = []
            for a in (p.get("agents") or [])[:40]:
                if isinstance(a, dict) and isinstance(a.get("agent"), str):
                    agents.append(
                        {
                            "agent": a["agent"][:32],
                            "status": str(a.get("status", ""))[:16],
                            "title": str(a.get("title") or "")[:80] or None,
                        }
                    )
            cleaned.append({"name": p["name"][:80], "agents": agents})
        out["projects"] = cleaned
    tokens = raw.get("tokens")
    if isinstance(tokens, dict):
        def num(v: Any) -> float:
            return float(v) if isinstance(v, (int, float)) and v >= 0 else 0.0

        out["tokens"] = {
            "total": num(tokens.get("total")),
            "costUsd": num(tokens.get("costUsd")),
            "today": num(tokens.get("today")),
            "todayCostUsd": num(tokens.get("todayCostUsd")),
            "week": num(tokens.get("week")),
            "weekCostUsd": num(tokens.get("weekCostUsd")),
            "byAgent": [
                {"agent": str(x.get("agent", ""))[:32], "total": num(x.get("total"))}
                for x in (tokens.get("byAgent") or [])[:20]
                if isinstance(x, dict)
            ],
        }
    listening = raw.get("listening")
    if isinstance(listening, dict) and isinstance(listening.get("track"), str):
        track = listening["track"].strip()[:120]
        artist = listening.get("artist")
        if track:
            out["listening"] = {
                "track": track,
                "artist": artist.strip()[:120] if isinstance(artist, str) else "",
            }
            uri = listening.get("uri")
            if isinstance(uri, str) and LISTENING_URI.fullmatch(uri):
                position = listening.get("positionMs")
                at = listening.get("at")
                out["listening"]["uri"] = uri
                out["listening"]["positionMs"] = (
                    int(position)
                    if isinstance(position, (int, float)) and 0 <= position < 86_400_000
                    else 0
                )
                if isinstance(at, (int, float)) and at > 0:
                    out["listening"]["at"] = int(at)
    status = raw.get("status")
    if isinstance(status, str):
        out["status"] = status[:16]
    text = raw.get("statusText")
    if isinstance(text, str) and text.strip():
        out["statusText"] = text.strip()[:MAX_STATUS_TEXT]
        until = raw.get("statusUntil")
        if isinstance(until, (int, float)) and until > 0:
            out["statusUntil"] = int(until)
    return out


# ---------------------------------------------------------------- HTTP: auth


class DevicePoll(BaseModel):
    device_code: str


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True}


@app.post("/api/auth/device/start")
async def device_start() -> dict[str, Any]:
    if not GITHUB_CLIENT_ID:
        raise HTTPException(503, "GitHub sign-in is not configured")
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            f"{GITHUB_WEB}/login/device/code",
            data={"client_id": GITHUB_CLIENT_ID, "scope": ""},
            headers={"Accept": "application/json"},
        )
    data = r.json()
    if r.status_code != 200 or "device_code" not in data:
        raise HTTPException(502, "GitHub did not start the sign-in")
    return {
        "deviceCode": data["device_code"],
        "userCode": data["user_code"],
        "verificationUri": data["verification_uri"],
        "interval": data.get("interval", 5),
        "expiresIn": data.get("expires_in", 900),
    }


@app.post("/api/auth/device/poll")
async def device_poll(body: DevicePoll) -> dict[str, Any]:
    if not GITHUB_CLIENT_ID:
        raise HTTPException(503, "GitHub sign-in is not configured")
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            f"{GITHUB_WEB}/login/oauth/access_token",
            data={
                "client_id": GITHUB_CLIENT_ID,
                "device_code": body.device_code[:200],
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
            headers={"Accept": "application/json"},
        )
        data = r.json()
        error = data.get("error")
        if error == "authorization_pending":
            return {"status": "pending"}
        if error == "slow_down":
            return {"status": "slow_down", "interval": data.get("interval", 10)}
        if error == "expired_token":
            return {"status": "expired"}
        if error == "access_denied":
            return {"status": "denied"}
        access = data.get("access_token")
        if not access:
            raise HTTPException(502, "GitHub did not finish the sign-in")
        # The GitHub token only reads who signed in; it is not stored.
        u = await client.get(
            f"{GITHUB_API}/user",
            headers={"Authorization": f"Bearer {access}", "Accept": "application/vnd.github+json"},
        )
    if u.status_code != 200:
        raise HTTPException(502, "Could not read the GitHub profile")
    s = get_store()
    user = s.upsert_user(u.json())
    token = s.create_session(user["id"])
    return {"status": "ok", "token": token, "user": user_lite(user)}


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in first")
    return authorization[7:].strip()


@app.get("/api/me")
def me(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    user = get_store().user_for_token(_bearer(authorization))
    if user is None:
        raise HTTPException(401, "Session expired")
    return user_lite(user)


@app.post("/api/auth/logout")
def logout(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    get_store().delete_session(_bearer(authorization))
    return {"ok": True}


def _user(authorization: str | None) -> sqlite3.Row:
    user = get_store().user_for_token(_bearer(authorization))
    if user is None:
        raise HTTPException(401, "Session expired")
    return user


def _safe_name(raw: str | None) -> str:
    from urllib.parse import unquote

    name = unquote(raw or "").replace("/", "_").replace("\\", "_").strip()
    name = "".join(ch for ch in name if ch.isprintable())
    return name[:MAX_FILE_NAME] or "arquivo"


@app.post("/api/files")
async def upload_file(
    request: Request,
    to: str,
    authorization: str | None = Header(default=None),
    x_file_name: str | None = Header(default=None),
) -> dict[str, Any]:
    """Raw body upload for one friend's chat. The message that uses it comes over the socket."""
    me_row = _user(authorization)
    s = get_store()
    if not LOGIN_RE.match(to):
        raise HTTPException(400, "Bad login")
    other = s.user_by_login(to)
    if other is None or not s.are_friends(me_row["id"], other["id"]):
        raise HTTPException(403, "Not friends")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
        raise HTTPException(413, "File too large")
    if s.bytes_used(me_row["id"]) >= MAX_USER_FILES_BYTES:
        raise HTTPException(507, "Upload quota used up")

    file_id = secrets.token_urlsafe(24)
    path = s.file_path(file_id)
    size = 0
    try:
        with open(path, "wb") as out:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise HTTPException(413, "File too large")
                out.write(chunk)
    except BaseException:
        if os.path.exists(path):
            os.remove(path)
        raise
    if size == 0:
        os.remove(path)
        raise HTTPException(400, "Empty file")
    mime = (request.headers.get("content-type") or "application/octet-stream").split(";")[0]
    mime = mime.strip().lower()[:100] or "application/octet-stream"
    row = s.add_file(file_id, me_row["id"], other["id"], _safe_name(x_file_name), mime, size)
    return file_view(row)


@app.get("/api/files/{file_id}")
def download_file(file_id: str, authorization: str | None = Header(default=None)) -> FileResponse:
    me_row = _user(authorization)
    s = get_store()
    row = s.get_file(file_id) if FILE_ID_RE.match(file_id) else None
    if row is None or me_row["id"] not in (row["owner"], row["recipient"]):
        raise HTTPException(404, "Not found")
    inline = row["mime"].startswith(INLINE_KINDS)
    return FileResponse(
        s.file_path(row["id"]),
        # Unknown types are served as plain bytes so nothing renders as a page.
        media_type=row["mime"] if inline else "application/octet-stream",
        filename=row["name"],
        content_disposition_type="inline" if inline else "attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400"},
    )



# ---------------------------------------------------------------- jam (listening together)

JAM_MAX_MEMBERS = 10
JAM_MAX_QUEUE = 100
JAM_INVITE_TTL_S = 10 * 60
# Someone whose app disconnects keeps their place this long (an update, a flaky network).
JAM_GRACE_S = 60
# When the queue runs out, the jam follows what the DJ's own Spotify autoplays next (songs like
# the last one). Without an answer in this time, the jam stops as before.
JAM_AUTOPLAY_WAIT_S = 15
# Songs already played in the jam, so autoplay never brings one back.
JAM_RECENT_MAX = 200
JAM_TRACK_URI = re.compile(r"^spotify:track:[A-Za-z0-9]{1,40}$")


def now_ms() -> int:
    return int(time.time() * 1000)


def clean_track(raw: Any) -> dict[str, Any] | None:
    """A track as the app describes it, validated: only `spotify:track:` URIs and bounded text."""
    if not isinstance(raw, dict):
        return None
    uri = raw.get("uri")
    if not isinstance(uri, str) or not JAM_TRACK_URI.match(uri):
        return None
    name = raw.get("name")
    artist = raw.get("artist")
    cover = raw.get("coverUrl")
    duration = raw.get("durationMs")
    return {
        "uri": uri,
        "name": name.strip()[:200] if isinstance(name, str) else "",
        "artist": artist.strip()[:200] if isinstance(artist, str) else "",
        "coverUrl": cover[:500] if isinstance(cover, str) and cover.startswith("https://") else None,
        "durationMs": int(duration)
        if isinstance(duration, (int, float)) and 0 < duration < 86_400_000
        else 0,
    }


class Jam:
    """One shared listening session: the track, whether it plays and where, and a shared queue.

    The server is the clock: `position_ms` is where the track was at `at_ms`; while playing, the
    position now is that plus the time since. Each app makes its own Spotify match this state.
    """

    def __init__(self, members: list[int]) -> None:
        self.id = secrets.token_urlsafe(9)
        self.members: list[int] = members
        self.track: dict[str, Any] | None = None
        self.playing = False
        self.position_ms = 0
        self.at_ms = now_ms()
        self.queue: list[dict[str, Any]] = []
        self.version = 0
        self.timer: asyncio.Task | None = None
        # Who chose the song playing now: their Spotify picks what follows the queue.
        self.dj: int | None = None
        self.waiting = False
        self.recent: list[str] = []

    def position_now(self, at: int | None = None) -> int:
        at = now_ms() if at is None else at
        pos = self.position_ms + (max(0, at - self.at_ms) if self.playing else 0)
        duration = (self.track or {}).get("durationMs") or 0
        return min(pos, duration) if duration else pos

    def set_position(self, position_ms: int) -> None:
        duration = (self.track or {}).get("durationMs") or 0
        position_ms = max(0, int(position_ms))
        self.position_ms = min(position_ms, duration) if duration else position_ms
        self.at_ms = now_ms()

    def play(self, track: dict[str, Any], position_ms: int = 0, by: int | None = None) -> None:
        self.track = track
        self.playing = True
        self.waiting = False
        self.set_position(position_ms)
        if by is not None:
            self.dj = by
        uri = track["uri"]
        if uri in self.recent:
            self.recent.remove(uri)
        self.recent = [*self.recent, uri][-JAM_RECENT_MAX:]

    def stop(self) -> None:
        self.playing = False
        self.waiting = False
        self.set_position(0)

    def advance(self) -> None:
        """The next song of the queue; with none, wait for the DJ's Spotify to pick one."""
        if self.queue:
            item = self.queue.pop(0)
            self.play(
                {k: item[k] for k in ("uri", "name", "artist", "coverUrl", "durationMs")},
                by=item.get("addedBy"),
            )
        elif self.track is not None:
            # The song counts as over for everyone (also on a skip) while the DJ's Spotify moves on.
            self.playing = True
            self.waiting = True
            self.set_position((self.track or {}).get("durationMs") or 0)
        else:
            self.stop()

    def dj_id(self) -> int | None:
        """The DJ while online in the jam, otherwise the first member online."""
        if self.dj in self.members and hub.online(self.dj):
            return self.dj
        return next((uid for uid in self.members if hub.online(uid)), self.dj)

    def view(self, s: Store) -> dict[str, Any]:
        logins = {}
        members = []
        for uid in self.members:
            row = s.user_by_id(uid)
            if row:
                logins[uid] = row["login"]
                members.append({**user_lite(row), "online": hub.online(uid)})
        return {
            "id": self.id,
            "members": members,
            "track": self.track,
            "playing": self.playing,
            "positionMs": self.position_ms,
            "at": self.at_ms,
            "serverNow": now_ms(),
            "queue": [
                {**item, "addedBy": logins.get(item["addedBy"], "")} for item in self.queue
            ],
            "waitingAutoplay": self.waiting,
            "dj": logins.get(self.dj_id() or 0, ""),
            "recent": self.recent[-50:],
            "version": self.version,
        }


class Jams:
    def __init__(self) -> None:
        self.by_id: dict[str, Jam] = {}
        self.of_user: dict[int, str] = {}
        # (from, to) -> when, plus what the inviter was playing.
        self.invites: dict[tuple[int, int], dict[str, Any]] = {}
        self.leave_timers: dict[int, asyncio.Task] = {}

    def jam_of(self, user_id: int) -> Jam | None:
        jam_id = self.of_user.get(user_id)
        return self.by_id.get(jam_id) if jam_id else None

    def invite(self, sender: int, to: int) -> dict[str, Any] | None:
        inv = self.invites.get((sender, to))
        if inv and time.time() - inv["at"] > JAM_INVITE_TTL_S:
            self.invites.pop((sender, to), None)
            return None
        return inv


jams = Jams()


async def broadcast_jam(jam: Jam) -> None:
    jam.version += 1
    schedule_track_end(jam)
    view = jam.view(get_store())
    for uid in list(jam.members):
        await hub.send(uid, {"type": "jam_state", "jam": view})


def schedule_track_end(jam: Jam) -> None:
    """While a track plays, the server moves to the next one when it ends."""
    if jam.timer is not None:
        jam.timer.cancel()
        jam.timer = None
    duration = (jam.track or {}).get("durationMs") or 0
    if not jam.playing or (not duration and not jam.waiting):
        return
    if jam.waiting:
        remaining = float(JAM_AUTOPLAY_WAIT_S)
    else:
        remaining = max(0, duration - jam.position_now()) / 1000 + 0.5
    version = jam.version

    async def ended() -> None:
        await asyncio.sleep(remaining)
        # Something changed meanwhile (a skip, a pause, a seek): that change rescheduled it.
        if jam.version != version or jams.by_id.get(jam.id) is not jam:
            return
        jam.timer = None
        if jam.waiting:
            jam.stop()  # The DJ's Spotify did not move on (autoplay off, or offline).
        else:
            jam.advance()
        await broadcast_jam(jam)

    try:
        jam.timer = asyncio.get_running_loop().create_task(ended())
    except RuntimeError:
        jam.timer = None


async def leave_jam(user_id: int) -> None:
    jam = jams.jam_of(user_id)
    jams.of_user.pop(user_id, None)
    if jam is None:
        return
    if user_id in jam.members:
        jam.members.remove(user_id)
    await hub.send(user_id, {"type": "jam_state", "jam": None})
    # A jam of one is over: the last person just listens on their own.
    if len(jam.members) < 2:
        for uid in jam.members:
            jams.of_user.pop(uid, None)
            await hub.send(uid, {"type": "jam_state", "jam": None})
        if jam.timer is not None:
            jam.timer.cancel()
        jams.by_id.pop(jam.id, None)
        return
    await broadcast_jam(jam)


def schedule_leave(user_id: int) -> None:
    if jams.jam_of(user_id) is None:
        return

    async def later() -> None:
        await asyncio.sleep(JAM_GRACE_S)
        jams.leave_timers.pop(user_id, None)
        if not hub.online(user_id):
            await leave_jam(user_id)

    old = jams.leave_timers.pop(user_id, None)
    if old:
        old.cancel()
    try:
        jams.leave_timers[user_id] = asyncio.get_running_loop().create_task(later())
    except RuntimeError:
        pass


async def handle_jam(user_id: int, kind: str, msg: dict[str, Any], ws: WebSocket) -> None:
    s = get_store()

    async def error(code: str) -> None:
        await ws.send_text(json.dumps({"type": "error", "code": code, "ref": kind}))

    if kind in ("jam_invite", "jam_accept", "jam_decline"):
        login = str(msg.get("login") or "")
        other = s.user_by_login(login) if LOGIN_RE.match(login) else None
        if other is None or other["id"] == user_id or not s.are_friends(user_id, other["id"]):
            await error("not_friends")
            return
        me_row = s.user_by_id(user_id)

        if kind == "jam_invite":
            mine = jams.jam_of(user_id)
            if mine is not None and other["id"] in mine.members:
                return
            if mine is not None and len(mine.members) >= JAM_MAX_MEMBERS:
                await error("jam_full")
                return
            jams.invites[(user_id, other["id"])] = {"at": time.time(), "track": None}
            # What the inviter plays now starts the jam when nobody else is playing.
            track = clean_track(msg.get("track"))
            if track:
                position = msg.get("positionMs")
                jams.invites[(user_id, other["id"])]["track"] = track
                jams.invites[(user_id, other["id"])]["positionMs"] = (
                    int(position) if isinstance(position, (int, float)) and position >= 0 else 0
                )
            await hub.send(other["id"], {"type": "jam_invite", "from": user_lite(me_row)})
            await hub.send(user_id, {"type": "jam_invite_sent", "login": other["login"]})
            return

        inv = jams.invite(other["id"], user_id)
        if kind == "jam_decline":
            jams.invites.pop((other["id"], user_id), None)
            await hub.send(other["id"], {"type": "jam_invite_declined", "login": me_row["login"]})
            return

        # jam_accept
        if inv is None:
            await error("jam_invite_expired")
            return
        jams.invites.pop((other["id"], user_id), None)
        if jams.jam_of(user_id) is not None:
            await leave_jam(user_id)
        jam = jams.jam_of(other["id"])
        if jam is None:
            jam = Jam([other["id"]])
            jams.by_id[jam.id] = jam
            jams.of_user[other["id"]] = jam.id
            # "Listen along" is asked of the friend who is playing: their song starts the jam.
            # When they play nothing, the song of the person who asked does.
            seed = clean_track(msg.get("track"))
            p = msg.get("positionMs")
            position = int(p) if isinstance(p, (int, float)) and p >= 0 else 0
            seed_by = user_id
            if seed is None and inv.get("track"):
                seed = inv["track"]
                position = inv.get("positionMs", 0) + int((time.time() - inv["at"]) * 1000)
                seed_by = other["id"]
            if seed is not None:
                jam.play(seed, position, by=seed_by)
        if len(jam.members) >= JAM_MAX_MEMBERS:
            await error("jam_full")
            return
        jam.members.append(user_id)
        jams.of_user[user_id] = jam.id
        await broadcast_jam(jam)
        return

    if kind == "jam_leave":
        await leave_jam(user_id)
        return

    if kind != "jam_control":
        return
    jam = jams.jam_of(user_id)
    if jam is None:
        await ws.send_text(json.dumps({"type": "jam_state", "jam": None}))
        return
    action = msg.get("action")
    position = msg.get("positionMs")
    has_position = isinstance(position, (int, float)) and position >= 0

    if action == "play":
        track = clean_track(msg.get("track"))
        if track is None:
            await error("bad_track")
            return
        jam.play(track, int(position) if has_position else 0, by=user_id)
    elif action == "autoplay":
        # The DJ's Spotify moved on by itself after the last song: everyone follows it.
        track = clean_track(msg.get("track"))
        if track is None:
            await error("bad_track")
            return
        if not jam.waiting or user_id != jam.dj_id() or track["uri"] in jam.recent:
            return
        jam.play(track, int(position) if has_position else 0, by=user_id)
    elif action == "pause":
        if not jam.playing:
            return
        jam.set_position(jam.position_now())
        jam.playing = False
        jam.waiting = False
    elif action == "resume":
        if jam.track is None or jam.playing:
            return
        jam.playing = True
        jam.at_ms = now_ms()
    elif action == "seek":
        if jam.track is None or not has_position:
            return
        jam.waiting = False
        jam.set_position(int(position))
    elif action == "next":
        jam.advance()
    elif action == "previous":
        if jam.track is None:
            return
        jam.waiting = False
        jam.set_position(0)
    elif action == "queue_add":
        track = clean_track(msg.get("track"))
        if track is None:
            await error("bad_track")
            return
        if len(jam.queue) >= JAM_MAX_QUEUE:
            await error("jam_queue_full")
            return
        # Nothing playing, or the queue already ran out: the song starts now.
        if jam.track is None or jam.waiting:
            jam.play(track, by=user_id)
        else:
            jam.queue.append({**track, "id": secrets.token_urlsafe(6), "addedBy": user_id})
    elif action == "queue_remove":
        item_id = msg.get("itemId")
        before = len(jam.queue)
        jam.queue = [item for item in jam.queue if item["id"] != item_id]
        if len(jam.queue) == before:
            return
    elif action == "queue_play":
        item_id = msg.get("itemId")
        index = next((i for i, item in enumerate(jam.queue) if item["id"] == item_id), None)
        if index is None:
            return
        # Everything before it is skipped, as in Spotify.
        jam.queue = jam.queue[index:]
        jam.advance()
    else:
        await error("bad_action")
        return
    await broadcast_jam(jam)



# ---------------------------------------------------------------- Spotify search (shared app)

SPOTIFY_CLIENT_ID = os.environ.get("SPOTIFY_CLIENT_ID", "")
SPOTIFY_CLIENT_SECRET = os.environ.get("SPOTIFY_CLIENT_SECRET", "")
SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token"
SPOTIFY_SEARCH_URL = "https://api.spotify.com/v1/search"
SPOTIFY_PAGE = 10
SEARCH_RATE_WINDOW_S = 60
SEARCH_RATE_MAX = 60


class SpotifyApp:
    """Catalog search with Alethe's own Spotify app (client credentials: no one's account), so
    anyone signed in to Friends can find songs for a jam without setting up Spotify."""

    def __init__(self) -> None:
        self.token = ""
        self.expires_at = 0.0
        self.lock = asyncio.Lock()
        self.calls: dict[int, deque[float]] = defaultdict(deque)

    def allow(self, user_id: int) -> bool:
        now = time.monotonic()
        calls = self.calls[user_id]
        while calls and now - calls[0] > SEARCH_RATE_WINDOW_S:
            calls.popleft()
        if len(calls) >= SEARCH_RATE_MAX:
            return False
        calls.append(now)
        return True

    async def access_token(self, client: httpx.AsyncClient) -> str:
        async with self.lock:
            if self.token and time.time() < self.expires_at - 60:
                return self.token
            r = await client.post(
                SPOTIFY_TOKEN_URL,
                data={"grant_type": "client_credentials"},
                auth=(SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET),
            )
            if r.status_code != 200:
                raise HTTPException(502, "Spotify refused the app")
            data = r.json()
            self.token = data.get("access_token", "")
            self.expires_at = time.time() + float(data.get("expires_in", 3600))
            return self.token


spotify_app = SpotifyApp()


def track_view(item: Any) -> dict[str, Any] | None:
    """A catalog track in the shape the app uses for its own Spotify results."""
    if not isinstance(item, dict):
        return None
    uri = item.get("uri")
    if not isinstance(uri, str) or not JAM_TRACK_URI.match(uri):
        return None
    artists = [a.get("name", "") for a in item.get("artists") or [] if isinstance(a, dict)]
    album = item.get("album") or {}
    images = album.get("images") or []
    cover = images[0].get("url") if images and isinstance(images[0], dict) else None
    return {
        "uri": uri,
        "name": str(item.get("name") or "")[:200],
        "artist": ", ".join(a for a in artists if a)[:200],
        "album": str(album.get("name") or "")[:200],
        "cover_url": cover if isinstance(cover, str) and cover.startswith("https://") else None,
        "duration_ms": int(item.get("duration_ms") or 0),
    }


@app.get("/api/spotify/search")
async def spotify_search(
    q: str, offset: int = 0, authorization: str | None = Header(default=None)
) -> dict[str, Any]:
    me_row = _user(authorization)
    if not SPOTIFY_CLIENT_ID or not SPOTIFY_CLIENT_SECRET:
        raise HTTPException(503, "Search is not set up on this server")
    query = q.strip()[:200]
    if not query:
        return {"tracks": [], "playlists": []}
    if not spotify_app.allow(me_row["id"]):
        raise HTTPException(429, "Too many searches")
    offset = max(0, min(int(offset), 990))
    async with httpx.AsyncClient(timeout=10) as client:
        token = await spotify_app.access_token(client)
        r = await client.get(
            SPOTIFY_SEARCH_URL,
            params={"q": query, "type": "track", "limit": SPOTIFY_PAGE, "offset": offset},
            headers={"Authorization": f"Bearer {token}"},
        )
        if r.status_code == 401:
            spotify_app.token = ""
        if r.status_code == 429:
            raise HTTPException(429, "Spotify is busy")
        if r.status_code != 200:
            raise HTTPException(502, "Spotify search failed")
    items = (r.json().get("tracks") or {}).get("items") or []
    return {"tracks": [t for t in (track_view(i) for i in items) if t], "playlists": []}

# ---------------------------------------------------------------- WebSocket


def snapshot_for(user_id: int) -> dict[str, Any]:
    s = get_store()
    me_row = s.user_by_id(user_id)
    friends = [r for r in (s.user_by_id(f) for f in s.friend_ids(user_id)) if r]
    incoming, outgoing = s.pending(user_id)
    unread = s.unread_counts(user_id)
    logins = {r["id"]: r["login"] for r in friends}
    return {
        "type": "ready",
        "me": user_lite(me_row),
        "friends": [friend_view(r) for r in friends],
        "incoming": [user_lite(r) for r in (s.user_by_id(i) for i in incoming) if r],
        "outgoing": [user_lite(r) for r in (s.user_by_id(i) for i in outgoing) if r],
        "unread": {logins[k]: v for k, v in unread.items() if k in logins},
        "jam": jam.view(s) if (jam := jams.jam_of(user_id)) else None,
    }


async def handle_frame(user_id: int, msg: dict[str, Any], ws: WebSocket) -> None:
    s = get_store()
    kind = msg.get("type")

    if kind == "presence":
        cleaned = clean_presence(msg.get("data"))
        if cleaned is None:
            return
        if len(json.dumps(cleaned)) > MAX_PRESENCE_BYTES:
            await ws.send_text(json.dumps({"type": "error", "code": "presence_too_large"}))
            return
        hub.presence[user_id] = cleaned
        if cleaned.get("status") == "invisible":
            hub.last.pop(user_id, None)
        await notify_friends(user_id)
        return

    if kind in ("friend_request", "friend_respond", "friend_remove", "chat_send", "chat_history", "chat_read"):
        login = str(msg.get("login") or msg.get("to") or msg.get("with") or "")
        if not LOGIN_RE.match(login):
            await ws.send_text(json.dumps({"type": "error", "code": "bad_login", "ref": kind}))
            return
        other = s.user_by_login(login)
        if other is None:
            await ws.send_text(
                json.dumps({"type": "error", "code": "not_found", "ref": kind, "login": login})
            )
            return
        if other["id"] == user_id:
            await ws.send_text(json.dumps({"type": "error", "code": "self", "ref": kind}))
            return
        me_row = s.user_by_id(user_id)

        if kind == "friend_request":
            if len(s.friend_ids(user_id)) >= MAX_FRIENDS:
                await ws.send_text(json.dumps({"type": "error", "code": "too_many", "ref": kind}))
                return
            result = s.request(user_id, other["id"])
            if result == "requested":
                await hub.send(user_id, {"type": "request_outgoing", "user": user_lite(other)})
                await hub.send(other["id"], {"type": "request_incoming", "user": user_lite(me_row)})
            elif result == "accepted":
                await hub.send(user_id, {"type": "request_removed", "login": other["login"]})
                await hub.send(other["id"], {"type": "request_removed", "login": me_row["login"]})
                await hub.send(user_id, {"type": "friend_update", "friend": friend_view(other)})
                await hub.send(other["id"], {"type": "friend_update", "friend": friend_view(me_row)})
            return

        if kind == "friend_respond":
            accept = bool(msg.get("accept"))
            if not s.respond(user_id, other["id"], accept):
                return
            await hub.send(user_id, {"type": "request_removed", "login": other["login"]})
            await hub.send(other["id"], {"type": "request_removed", "login": me_row["login"]})
            if accept:
                await hub.send(user_id, {"type": "friend_update", "friend": friend_view(other)})
                await hub.send(other["id"], {"type": "friend_update", "friend": friend_view(me_row)})
            return

        if kind == "friend_remove":
            if s.remove(user_id, other["id"]):
                await hub.send(user_id, {"type": "friend_removed", "login": other["login"]})
                await hub.send(other["id"], {"type": "friend_removed", "login": me_row["login"]})
                await hub.send(user_id, {"type": "request_removed", "login": other["login"]})
                await hub.send(other["id"], {"type": "request_removed", "login": me_row["login"]})
            return

        if not s.are_friends(user_id, other["id"]):
            await ws.send_text(json.dumps({"type": "error", "code": "not_friends", "ref": kind}))
            return

        if kind == "chat_send":
            text = str(msg.get("text") or "").strip()
            file_id = msg.get("fileId")
            if file_id is not None:
                upload = s.get_file(str(file_id)) if FILE_ID_RE.match(str(file_id)) else None
                # Only an unused upload of this sender, made for this chat.
                if (
                    upload is None
                    or upload["owner"] != user_id
                    or upload["recipient"] != other["id"]
                    or upload["message_id"] is not None
                ):
                    await ws.send_text(json.dumps({"type": "error", "code": "bad_file", "ref": kind}))
                    return
                file_id = upload["id"]
            if not text and not file_id:
                return
            if len(text) > MAX_CHAT_CHARS:
                await ws.send_text(json.dumps({"type": "error", "code": "too_long", "ref": kind}))
                return
            row = s.add_message(user_id, other["id"], text, file_id)
            view = message_view(row, s)
            client_id = msg.get("clientId")
            await hub.send(user_id, {"type": "chat_message", "message": view, "clientId": client_id})
            await hub.send(other["id"], {"type": "chat_message", "message": view})
            return

        if kind == "chat_history":
            before = msg.get("before")
            rows = s.history(user_id, other["id"], before if isinstance(before, int) else None)
            await ws.send_text(
                json.dumps(
                    {
                        "type": "chat_history",
                        "with": other["login"],
                        "messages": [message_view(r, s) for r in rows],
                        "done": len(rows) < HISTORY_PAGE,
                        "before": before if isinstance(before, int) else None,
                    },
                    ensure_ascii=False,
                )
            )
            return

        if kind == "chat_read":
            s.mark_read(user_id, other["id"])
            return

    if isinstance(kind, str) and kind.startswith("jam_"):
        await handle_jam(user_id, kind, msg, ws)
        return

    if kind == "ping":
        await ws.send_text(json.dumps({"type": "pong"}))


@app.websocket("/ws")
async def socket(ws: WebSocket) -> None:
    await ws.accept()
    s = get_store()
    # The token comes in the first frame, never in the URL, so it stays out of access logs.
    try:
        first = await asyncio.wait_for(ws.receive_text(), timeout=10)
        auth = json.loads(first)
        user = s.user_for_token(str(auth.get("token") or "")) if auth.get("type") == "auth" else None
    except Exception:
        user = None
    if user is None:
        await ws.send_text(json.dumps({"type": "error", "code": "unauthorized"}))
        await ws.close(code=4401)
        return

    user_id = user["id"]
    was_online = visible_online(user_id)
    if not hub.online(user_id) and auth.get("invisible") is True:
        hub.presence[user_id] = {"status": "invisible"}
    hub.sockets[user_id].add(ws)
    pending_leave = jams.leave_timers.pop(user_id, None)
    if pending_leave:
        pending_leave.cancel()
    s.touch(user_id)
    await ws.send_text(json.dumps(snapshot_for(user_id), ensure_ascii=False))
    if not was_online and visible_online(user_id):
        await notify_friends(user_id)

    frames: deque[float] = deque()
    try:
        while True:
            text = await ws.receive_text()
            now = time.monotonic()
            frames.append(now)
            while frames and now - frames[0] > RATE_WINDOW_S:
                frames.popleft()
            if len(frames) > RATE_MAX_FRAMES:
                await ws.send_text(json.dumps({"type": "error", "code": "rate_limited"}))
                continue
            if len(text) > MAX_FRAME_BYTES:
                await ws.send_text(json.dumps({"type": "error", "code": "frame_too_large"}))
                continue
            try:
                msg = json.loads(text)
            except ValueError:
                continue
            if isinstance(msg, dict):
                await handle_frame(user_id, msg, ws)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        hub.sockets[user_id].discard(ws)
        if not hub.sockets[user_id]:
            hub.sockets.pop(user_id, None)
            last = hub.presence.pop(user_id, None)
            if last and last.get("status") != "invisible":
                hub.last[user_id] = {**last, "at": int(time.time() * 1000)}
            else:
                hub.last.pop(user_id, None)
            s.touch(user_id)
            await notify_friends(user_id)
            schedule_leave(user_id)
