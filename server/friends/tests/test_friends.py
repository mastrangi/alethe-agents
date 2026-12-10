import importlib
import json
import os
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))


@pytest.fixture()
def env(tmp_path):
    import main

    main = importlib.reload(main)
    main.store = main.Store(str(tmp_path / "friends.db"))
    client = TestClient(main.app)

    def make_user(login, gh_id):
        user = main.store.upsert_user({"id": gh_id, "login": login, "name": login.title()})
        return main.store.create_session(user["id"])

    return main, client, make_user


def connect(client, token):
    ws = client.websocket_connect("/ws")
    sock = ws.__enter__()
    sock.send_text(json.dumps({"type": "auth", "token": token}))
    ready = sock.receive_json()
    return ws, sock, ready


def test_rejects_bad_token(env):
    _, client, _ = env
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"type": "auth", "token": "nope"}))
        assert ws.receive_json()["code"] == "unauthorized"


def test_friend_request_accept_presence_and_chat(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    bia = make_user("bia", 2)

    ws_a, a, ready_a = connect(client, ana)
    assert ready_a["type"] == "ready" and ready_a["friends"] == []
    ws_b, b, _ = connect(client, bia)

    a.send_text(json.dumps({"type": "friend_request", "login": "BIA"}))
    assert a.receive_json() == {"type": "request_outgoing", "user": {"login": "bia", "name": "Bia", "avatarUrl": None}}
    assert b.receive_json()["type"] == "request_incoming"

    # Not friends yet: chat is refused.
    b.send_text(json.dumps({"type": "chat_send", "to": "ana", "text": "oi"}))
    assert b.receive_json()["code"] == "not_friends"

    b.send_text(json.dumps({"type": "friend_respond", "login": "ana", "accept": True}))
    assert b.receive_json()["type"] == "request_removed"
    update = b.receive_json()
    assert update["type"] == "friend_update" and update["friend"]["login"] == "ana"
    assert update["friend"]["online"] is True
    assert a.receive_json()["type"] == "request_removed"
    assert a.receive_json()["friend"]["login"] == "bia"

    # Presence is cleaned: unknown fields and oversized strings are dropped.
    a.send_text(
        json.dumps(
            {
                "type": "presence",
                "data": {
                    "projects": [{"name": "app", "path": "/secret", "agents": [{"agent": "claude", "status": "working", "prompt": "x"}]}],
                    "tokens": {"total": 1200, "costUsd": 0.5, "today": 100, "todayCostUsd": 0.1},
                    "secret": "nope",
                },
            }
        )
    )
    seen = b.receive_json()
    presence = seen["friend"]["presence"]
    assert "secret" not in presence
    assert presence["projects"] == [{"name": "app", "agents": [{"agent": "claude", "status": "working", "title": None}]}]
    assert presence["tokens"]["total"] == 1200

    a.send_text(json.dumps({"type": "chat_send", "to": "bia", "text": "oi bia", "clientId": "c1"}))
    mine = a.receive_json()
    assert mine["clientId"] == "c1" and mine["message"]["text"] == "oi bia"
    theirs = b.receive_json()
    assert theirs["message"]["from"] == "ana" and theirs["message"]["to"] == "bia"

    b.send_text(json.dumps({"type": "chat_history", "with": "ana"}))
    history = b.receive_json()
    assert [m["text"] for m in history["messages"]] == ["oi bia"]
    assert main.store.unread_counts(main.store.user_by_login("bia")["id"]) != {}
    b.send_text(json.dumps({"type": "chat_read", "with": "ana"}))
    b.send_text(json.dumps({"type": "ping"}))
    assert b.receive_json()["type"] == "pong"
    assert main.store.unread_counts(main.store.user_by_login("bia")["id"]) == {}

    # Going offline tells friends and drops the presence.
    ws_a.__exit__(None, None, None)
    offline = b.receive_json()
    assert offline["friend"]["online"] is False and offline["friend"]["presence"] is None
    # ...but friends still see where they left off, with when.
    last = offline["friend"]["lastPresence"]
    assert last["projects"][0]["name"] == "app" and last["at"] > 0
    ws_b.__exit__(None, None, None)


def test_mutual_requests_become_friends(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    make_user("bia", 2)
    ws, a, _ = connect(client, ana)
    a.send_text(json.dumps({"type": "friend_request", "login": "bia"}))
    a.receive_json()
    bia_id = main.store.user_by_login("bia")["id"]
    ana_id = main.store.user_by_login("ana")["id"]
    assert main.store.request(bia_id, ana_id) == "accepted"
    assert main.store.are_friends(ana_id, bia_id)
    ws.__exit__(None, None, None)


def test_unknown_and_invalid_logins(env):
    _, client, make_user = env
    ana = make_user("ana", 1)
    ws, a, _ = connect(client, ana)
    a.send_text(json.dumps({"type": "friend_request", "login": "ghost"}))
    assert a.receive_json()["code"] == "not_found"
    a.send_text(json.dumps({"type": "friend_request", "login": "../etc"}))
    assert a.receive_json()["code"] == "bad_login"
    a.send_text(json.dumps({"type": "friend_request", "login": "ana"}))
    assert a.receive_json()["code"] == "self"
    ws.__exit__(None, None, None)


def test_me_and_logout(env):
    _, client, make_user = env
    token = make_user("ana", 1)
    assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).json()["login"] == "ana"
    client.post("/api/auth/logout", headers={"Authorization": f"Bearer {token}"})
    assert client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_invisible_people_look_offline(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    bia = make_user("bia", 2)
    ana_id = main.store.user_by_login("ana")["id"]
    bia_id = main.store.user_by_login("bia")["id"]
    main.store.request(ana_id, bia_id)
    main.store.request(bia_id, ana_id)

    ws_b, b, _ = connect(client, bia)
    ws = client.websocket_connect("/ws")
    a = ws.__enter__()
    a.send_text(json.dumps({"type": "auth", "token": ana, "invisible": True}))
    ready = a.receive_json()
    assert ready["friends"][0]["online"] is True
    # Bia was not told Ana came online; the next frame Bia gets is the pong.
    b.send_text(json.dumps({"type": "ping"}))
    assert b.receive_json()["type"] == "pong"
    b.send_text(json.dumps({"type": "chat_history", "with": "ana"}))
    assert b.receive_json()["type"] == "chat_history"

    # Turning visibility back on announces her.
    a.send_text(json.dumps({"type": "presence", "data": {"status": "online"}}))
    seen = b.receive_json()
    assert seen["friend"]["online"] is True
    ws.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_app_origin_passes_cors_preflight(env):
    _, client, _ = env
    response = client.options(
        "/api/auth/device/start",
        headers={
            "Origin": "tauri://localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "tauri://localhost"


def test_other_origins_get_no_cors(env):
    _, client, _ = env
    response = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


def befriend(main, a_id, b_id):
    main.store.request(a_id, b_id)
    main.store.respond(b_id, a_id, True)


def test_status_text_and_week_tokens_reach_friends(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    bia = make_user("bia", 2)
    befriend(main, main.store.user_by_login("ana")["id"], main.store.user_by_login("bia")["id"])
    ws_a, a, _ = connect(client, ana)
    ws_b, b, _ = connect(client, bia)
    a.send_text(json.dumps({"type": "presence", "data": {
        "status": "online", "statusText": "  focado no app " + "x" * 200, "statusUntil": 123,
        "tokens": {"total": 10, "week": 7, "weekCostUsd": 0.2},
    }}))
    presence = b.receive_json()["friend"]["presence"]
    assert presence["statusText"].startswith("focado no app") and len(presence["statusText"]) == 80
    assert presence["statusUntil"] == 123
    assert presence["tokens"]["week"] == 7
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_files_only_between_the_two_friends(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    bia = make_user("bia", 2)
    cris = make_user("cris", 3)
    befriend(main, main.store.user_by_login("ana")["id"], main.store.user_by_login("bia")["id"])
    auth = lambda token: {"Authorization": f"Bearer {token}"}

    refused = client.post("/api/files?to=cris", content=b"x", headers=auth(ana))
    assert refused.status_code == 403
    assert client.post("/api/files?to=bia", content=b"x").status_code == 401

    up = client.post(
        "/api/files?to=bia",
        content=b"\x89PNGfake",
        headers={**auth(ana), "Content-Type": "image/png", "X-File-Name": "foto%20praia.png"},
    )
    assert up.status_code == 200
    file = up.json()
    assert file["name"] == "foto praia.png" and file["mime"] == "image/png" and file["size"] == 8

    ws_a, a, _ = connect(client, ana)
    ws_b, b, _ = connect(client, bia)
    assert a.receive_json()["friend"]["login"] == "bia"  # bia came online
    a.send_text(json.dumps({"type": "chat_send", "to": "bia", "text": "", "fileId": file["id"]}))
    sent = a.receive_json()["message"]
    assert sent["file"]["id"] == file["id"] and sent["text"] == ""
    assert b.receive_json()["message"]["file"]["name"] == "foto praia.png"
    # The same upload cannot be sent twice, nor by someone else.
    a.send_text(json.dumps({"type": "chat_send", "to": "bia", "fileId": file["id"]}))
    assert a.receive_json()["code"] == "bad_file"
    b.send_text(json.dumps({"type": "chat_send", "to": "ana", "fileId": file["id"]}))
    assert b.receive_json()["code"] == "bad_file"

    got = client.get(f"/api/files/{file['id']}", headers=auth(bia))
    assert got.status_code == 200 and got.content == b"\x89PNGfake"
    assert got.headers["content-type"] == "image/png"
    assert client.get(f"/api/files/{file['id']}", headers=auth(cris)).status_code == 404

    other = client.post(
        "/api/files?to=bia",
        content=b"<html>",
        headers={**auth(ana), "Content-Type": "text/html", "X-File-Name": "x.html"},
    ).json()
    served = client.get(f"/api/files/{other['id']}", headers=auth(bia))
    assert served.headers["content-type"] == "application/octet-stream"
    assert served.headers["content-disposition"].startswith("attachment")
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_file_too_large(env):
    main, client, make_user = env
    ana = make_user("ana", 1)
    make_user("bia", 2)
    befriend(main, main.store.user_by_login("ana")["id"], main.store.user_by_login("bia")["id"])
    main.MAX_FILE_BYTES = 4
    response = client.post("/api/files?to=bia", content=b"12345", headers={"Authorization": f"Bearer {ana}"})
    assert response.status_code == 413
    assert os.listdir(main.store.files_dir) == []


def test_listening_is_trimmed_and_validated(env):
    main, _, _ = env
    clean = main.clean_presence(
        {"status": "online", "listening": {"track": "  " + "x" * 300, "artist": 5, "url": "evil"}}
    )
    assert clean["listening"] == {"track": "x" * 120, "artist": ""}
    assert "listening" not in main.clean_presence({"listening": {"track": "  "}})
    assert "listening" not in main.clean_presence({"listening": "Song"})


def test_listening_uri_and_position_are_validated(env):
    main, _, _ = env
    clean = main.clean_presence(
        {"listening": {"track": "Song", "uri": "spotify:track:abc123", "positionMs": 4200.7, "at": 99}}
    )
    assert clean["listening"] == {
        "track": "Song",
        "artist": "",
        "uri": "spotify:track:abc123",
        "positionMs": 4200,
        "at": 99,
    }
    bad = main.clean_presence(
        {"listening": {"track": "Song", "uri": 'spotify:track:a" & quit', "positionMs": -1}}
    )
    assert "uri" not in bad["listening"] and "positionMs" not in bad["listening"]
    odd = main.clean_presence(
        {"listening": {"track": "Song", "uri": "spotify:track:x", "positionMs": "9", "at": -5}}
    )
    assert odd["listening"]["positionMs"] == 0 and "at" not in odd["listening"]


def befriend_live(a, b, login_a, login_b):
    a.send_text(json.dumps({"type": "friend_request", "login": login_b}))
    a.receive_json()
    b.receive_json()
    b.send_text(json.dumps({"type": "friend_respond", "login": login_a, "accept": True}))
    for sock in (a, b):
        for _ in range(2):
            sock.receive_json()


def receive_type(sock, kind):
    for _ in range(20):
        frame = sock.receive_json()
        if frame["type"] == kind:
            return frame
    raise AssertionError(f"no {kind}")


SONG = {"uri": "spotify:track:abc123", "name": "Song", "artist": "Band", "durationMs": 200000,
        "coverUrl": "https://i.scdn.co/x.jpg"}
OTHER = {"uri": "spotify:track:def456", "name": "Other", "artist": "Band", "durationMs": 180000}


def test_jam_invite_accept_and_shared_controls(env):
    main, client, make_user = env
    ws_a, a, _ = connect(client, make_user("ana", 1))
    ws_b, b, _ = connect(client, make_user("bia", 2))
    befriend_live(a, b, "ana", "bia")

    # Ana asks to listen along with Bia, who is playing SONG.
    a.send_text(json.dumps({"type": "jam_invite", "login": "bia"}))
    assert receive_type(a, "jam_invite_sent")["login"] == "bia"
    assert receive_type(b, "jam_invite")["from"]["login"] == "ana"
    b.send_text(json.dumps({"type": "jam_accept", "login": "ana", "track": SONG, "positionMs": 30000}))
    jam_a = receive_type(a, "jam_state")["jam"]
    jam_b = receive_type(b, "jam_state")["jam"]
    assert jam_a["id"] == jam_b["id"]
    assert jam_a["track"]["uri"] == SONG["uri"] and jam_a["playing"] is True
    assert jam_a["positionMs"] == 30000
    assert sorted(m["login"] for m in jam_a["members"]) == ["ana", "bia"]

    # Both control it: Ana queues, Bia pauses, Ana skips to the queued song.
    a.send_text(json.dumps({"type": "jam_control", "action": "queue_add", "track": OTHER}))
    queued = receive_type(b, "jam_state")["jam"]
    assert [q["uri"] for q in queued["queue"]] == [OTHER["uri"]]
    assert queued["queue"][0]["addedBy"] == "ana"
    receive_type(a, "jam_state")
    b.send_text(json.dumps({"type": "jam_control", "action": "pause"}))
    assert receive_type(a, "jam_state")["jam"]["playing"] is False
    receive_type(b, "jam_state")
    a.send_text(json.dumps({"type": "jam_control", "action": "next"}))
    after = receive_type(b, "jam_state")["jam"]
    assert after["track"]["uri"] == OTHER["uri"] and after["playing"] is True
    assert after["queue"] == [] and after["positionMs"] == 0
    receive_type(a, "jam_state")

    # Bia leaves: a jam of one is over for Ana too.
    b.send_text(json.dumps({"type": "jam_leave"}))
    assert receive_type(b, "jam_state")["jam"] is None
    assert receive_type(a, "jam_state")["jam"] is None
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_jam_needs_friendship_and_a_valid_invite(env):
    main, client, make_user = env
    ws_a, a, _ = connect(client, make_user("ana", 1))
    ws_b, b, _ = connect(client, make_user("bia", 2))
    a.send_text(json.dumps({"type": "jam_invite", "login": "bia"}))
    assert a.receive_json()["code"] == "not_friends"
    befriend_live(a, b, "ana", "bia")
    # Accepting without an invite does nothing.
    b.send_text(json.dumps({"type": "jam_accept", "login": "ana"}))
    assert b.receive_json()["code"] == "jam_invite_expired"
    # Controls outside a jam only say there is none.
    a.send_text(json.dumps({"type": "jam_control", "action": "next"}))
    assert a.receive_json() == {"type": "jam_state", "jam": None}
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_jam_rejects_bad_tracks():
    import main

    assert main.clean_track({"uri": "spotify:playlist:x"}) is None
    assert main.clean_track({"uri": "javascript:alert(1)"}) is None
    track = main.clean_track({**SONG, "coverUrl": "http://insecure", "name": "x" * 500})
    assert track["coverUrl"] is None and len(track["name"]) == 200


def test_jam_position_and_queue_order():
    import main

    jam = main.Jam([1, 2])
    jam.play(main.clean_track(SONG), 10_000)
    jam.at_ms -= 5_000
    assert 14_900 <= jam.position_now() <= 15_100
    jam.playing = False
    jam.set_position(999_999)
    assert jam.position_now() == SONG["durationMs"]
    jam.queue = [{**main.clean_track(OTHER), "id": "q1", "addedBy": 1}]
    jam.advance()
    assert jam.track["uri"] == OTHER["uri"] and jam.playing and jam.queue == []
    # The queue ran out: the song counts as over while the DJ's Spotify picks the next one.
    jam.advance()
    assert jam.waiting and jam.playing and jam.position_ms == OTHER["durationMs"]
    jam.stop()
    assert jam.playing is False and jam.position_ms == 0 and not jam.waiting
    assert jam.recent == [SONG["uri"], OTHER["uri"]]


def test_jam_moves_to_the_next_song_when_one_ends(env):
    main, client, make_user = env
    ws_a, a, _ = connect(client, make_user("ana", 1))
    ws_b, b, _ = connect(client, make_user("bia", 2))
    befriend_live(a, b, "ana", "bia")
    short = {**SONG, "durationMs": 300}
    a.send_text(json.dumps({"type": "jam_invite", "login": "bia"}))
    receive_type(b, "jam_invite")
    b.send_text(json.dumps({"type": "jam_accept", "login": "ana", "track": short}))
    receive_type(a, "jam_state")
    a.send_text(json.dumps({"type": "jam_control", "action": "queue_add", "track": OTHER}))
    receive_type(a, "jam_state")
    # About 0.3 s of song plus the half second the server waits: then OTHER plays.
    moved = receive_type(a, "jam_state")["jam"]
    assert moved["track"]["uri"] == OTHER["uri"] and moved["queue"] == []
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_jam_follows_the_djs_autoplay_when_the_queue_runs_out(env):
    main, client, make_user = env
    ws_a, a, _ = connect(client, make_user("ana", 1))
    ws_b, b, _ = connect(client, make_user("bia", 2))
    befriend_live(a, b, "ana", "bia")
    a.send_text(json.dumps({"type": "jam_invite", "login": "bia"}))
    receive_type(b, "jam_invite")
    b.send_text(json.dumps({"type": "jam_accept", "login": "ana"}))
    empty = receive_type(a, "jam_state")["jam"]
    receive_type(b, "jam_state")
    # A jam can start with nobody listening; the first song picked starts it.
    assert empty["track"] is None
    a.send_text(json.dumps({"type": "jam_control", "action": "play", "track": SONG}))
    started = receive_type(b, "jam_state")["jam"]
    receive_type(a, "jam_state")
    assert started["dj"] == "ana" and started["recent"] == [SONG["uri"]]

    # Skipping with an empty queue: the song ends for everyone and the jam waits for Ana's Spotify.
    b.send_text(json.dumps({"type": "jam_control", "action": "next"}))
    waiting = receive_type(a, "jam_state")["jam"]
    receive_type(b, "jam_state")
    assert waiting["waitingAutoplay"] is True and waiting["positionMs"] == SONG["durationMs"]

    # Only the DJ's Spotify is followed, and never a song already played.
    b.send_text(json.dumps({"type": "jam_control", "action": "autoplay", "track": OTHER}))
    a.send_text(json.dumps({"type": "jam_control", "action": "autoplay", "track": SONG}))
    a.send_text(json.dumps({"type": "jam_control", "action": "autoplay", "track": OTHER,
                            "positionMs": 1200}))
    moved = receive_type(b, "jam_state")["jam"]
    assert moved["track"]["uri"] == OTHER["uri"] and moved["waitingAutoplay"] is False
    assert moved["positionMs"] == 1200 and moved["recent"] == [SONG["uri"], OTHER["uri"]]
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_jam_stops_when_the_djs_spotify_does_not_move_on(env, monkeypatch):
    main, client, make_user = env
    monkeypatch.setattr(main, "JAM_AUTOPLAY_WAIT_S", 0.3)
    ws_a, a, _ = connect(client, make_user("ana", 1))
    ws_b, b, _ = connect(client, make_user("bia", 2))
    befriend_live(a, b, "ana", "bia")
    a.send_text(json.dumps({"type": "jam_invite", "login": "bia"}))
    receive_type(b, "jam_invite")
    b.send_text(json.dumps({"type": "jam_accept", "login": "ana", "track": SONG}))
    receive_type(a, "jam_state")
    a.send_text(json.dumps({"type": "jam_control", "action": "next"}))
    assert receive_type(a, "jam_state")["jam"]["waitingAutoplay"] is True
    stopped = receive_type(a, "jam_state")["jam"]
    assert stopped["playing"] is False and stopped["waitingAutoplay"] is False
    ws_a.__exit__(None, None, None)
    ws_b.__exit__(None, None, None)


def test_spotify_search_needs_sign_in_and_shapes_tracks(env, monkeypatch):
    main, client, make_user = env
    assert client.get("/api/spotify/search", params={"q": "x"}).status_code == 401
    token = make_user("ana", 1)
    auth = {"Authorization": f"Bearer {token}"}
    monkeypatch.setattr(main, "SPOTIFY_CLIENT_ID", "")
    assert client.get("/api/spotify/search", params={"q": "x"}, headers=auth).status_code == 503

    item = {
        "uri": "spotify:track:abc", "name": "Song", "duration_ms": 1000,
        "artists": [{"name": "A"}, {"name": "B"}],
        "album": {"name": "Alb", "images": [{"url": "https://i.scdn.co/big"}]},
    }
    assert main.track_view(item) == {
        "uri": "spotify:track:abc", "name": "Song", "artist": "A, B", "album": "Alb",
        "cover_url": "https://i.scdn.co/big", "duration_ms": 1000,
    }
    assert main.track_view({**item, "uri": "spotify:episode:x"}) is None
    # Rate limit per person.
    app_ = main.SpotifyApp()
    assert all(app_.allow(1) for _ in range(main.SEARCH_RATE_MAX))
    assert app_.allow(1) is False and app_.allow(2) is True
