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
