"""Exercise real account sessions and team authorization against SQLite."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from knowledge_workspace.access.accounts import insert_account, initialize_admin
from knowledge_workspace.access.schemas import AccountDetails
from knowledge_workspace.access.permissions import require_library, require_team
from knowledge_workspace.access.router import router
from knowledge_workspace.core.common import APIError, new_id, now
from knowledge_workspace.core.database import Database


API = "/api/v1"
WORKSPACE = f"{API}/knowledge-workspace"
PASSWORD = "correct-password-2026"


@pytest.fixture
def workspace(tmp_path):
    db = Database(tmp_path)
    app = FastAPI()
    app.state.db = db

    @app.exception_handler(APIError)
    async def api_exception(_: Request, exc: APIError):
        return JSONResponse(
            status_code=exc.status,
            content={"code": exc.status, "message": exc.message, "data": None},
        )

    app.include_router(router)
    with TestClient(app) as client:
        yield client, db


def _data(response):
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["code"] == 0, body
    return body["data"]


def _create_account_and_login(client, person):
    account = person
    with client.app.state.db.transaction(write=True) as conn:
        user = insert_account(
            conn, AccountDetails(account=account, nickname=person, password=PASSWORD)
        )
    profile = {"id": user.id, "account": user.account, "nickname": user.nickname, "avatar": None}
    session = client.post(
        f"{API}/auth/login", json={"account": account, "password": PASSWORD}
    )
    token = _data(session)["access_token"]
    assert session.headers["Authorization"] == f"Bearer {token}"
    return profile, {"Authorization": f"Bearer {token}"}


def _create_team(client, headers, name):
    return _data(
        client.post(f"{WORKSPACE}/teams", headers=headers, json={"name": name})
    )


def _create_library(client, headers, team, name):
    return client.post(
        f"{WORKSPACE}/teams/{team['id']}/libraries",
        headers=headers,
        json={"name": name},
    )


def _add_member(client, headers, team, member, role):
    return client.post(
        f"{WORKSPACE}/teams/{team['id']}/members",
        headers=headers,
        json={"account": member["account"], "role": role},
    )


def _update_role(client, headers, team, member, role):
    return client.patch(
        f"{WORKSPACE}/teams/{team['id']}/members/{member['id']}",
        headers=headers,
        json={"role": role},
    )


def test_sessions_are_hashed_expiring_and_revocable(workspace):
    client, db = workspace
    user, headers = _create_account_and_login(client, "owner")
    token = headers["Authorization"].removeprefix("Bearer ")

    duplicate = client.post(
        f"{API}/users",
        json={
            "account": " OWNER ",
            "nickname": "Other name",
            "password": PASSWORD,
        },
    )
    assert duplicate.status_code in {404, 405}
    assert client.post(
        f"{API}/auth/login",
        json={"account": user["account"], "password": "wrong-password"},
    ).status_code == 400
    assert client.get(f"{API}/users/me").status_code == 401

    assert _data(client.get(f"{API}/users/me", headers=headers)) == user
    assert _data(client.get(
        f"{API}/users/me", headers={"Authorization": token}
    )) == user
    updated = _data(client.patch(
        f"{API}/users/me", headers=headers, json={"nickname": "修改后"}
    ))
    assert updated["nickname"] == "修改后"

    with db.transaction(write=True) as conn:
        row = conn.execute("SELECT password_hash FROM users").fetchone()
        assert row["password_hash"].startswith("pbkdf2_sha256$")
        assert PASSWORD not in row["password_hash"]
        session = conn.execute("SELECT token_hash FROM sessions").fetchone()
        assert token not in session["token_hash"]
        past = datetime.now(timezone.utc) - timedelta(seconds=5)
        conn.execute(
            "UPDATE sessions SET expires_at = ?",
            (past.isoformat(timespec="seconds"),),
        )
    assert client.get(f"{API}/users/me", headers=headers).status_code == 401

    login = _data(client.post(
        f"{API}/auth/login", json={"account": user["account"], "password": PASSWORD}
    ))
    new_headers = {"Authorization": f"Bearer {login['access_token']}"}
    _data(client.post(f"{API}/auth/logout", headers=new_headers))
    assert client.get(f"{API}/users/me", headers=new_headers).status_code == 401
    with db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0


def test_membership_admin_edit_reader_and_team_isolation(workspace):
    client, db = workspace
    owner, owner_headers = _create_account_and_login(client, "owner")
    admin, admin_headers = _create_account_and_login(client, "admin")
    editor, editor_headers = _create_account_and_login(client, "editor")
    reader, reader_headers = _create_account_and_login(client, "reader")

    team = _create_team(client, owner_headers, "研发团队")
    private_team = _create_team(client, owner_headers, "私有团队")
    library = _data(_create_library(client, owner_headers, team, "研发手册"))
    private_library = _data(_create_library(
        client, owner_headers, private_team, "私有资料"
    ))

    assert library["team_id"] == team["id"]
    assert _data(client.get(f"{WORKSPACE}/teams", headers=editor_headers)) == []
    assert client.get(
        f"{WORKSPACE}/teams/{team['id']}/members", headers=editor_headers
    ).status_code == 403
    assert client.get(
        f"{WORKSPACE}/teams/{team['id']}/libraries", headers=editor_headers
    ).status_code == 403

    _data(_add_member(client, owner_headers, team, admin, "admin"))
    _data(_add_member(client, admin_headers, team, editor, "normal"))
    _data(_add_member(client, owner_headers, team, reader, "reader"))
    assert _add_member(client, owner_headers, team, reader, "reader").status_code == 409
    assert _add_member(
        client, owner_headers, team, {"account": "missing"}, "normal"
    ).status_code == 404
    assert _add_member(client, editor_headers, team, owner, "reader").status_code == 403
    assert _update_role(client, admin_headers, team, owner, "reader").status_code == 403
    assert _update_role(client, reader_headers, team, reader, "admin").status_code == 403

    listed_teams = _data(client.get(f"{WORKSPACE}/teams", headers=reader_headers))
    assert [(t["id"], t["role"], t["member_count"]) for t in listed_teams] == [
        (team["id"], "reader", 4)
    ]
    members = _data(client.get(
        f"{WORKSPACE}/teams/{team['id']}/members", headers=reader_headers
    ))
    assert {row["id"]: row["role"] for row in members} == {
        owner["id"]: "owner",
        admin["id"]: "admin",
        editor["id"]: "normal",
        reader["id"]: "reader",
    }
    assert _create_library(client, reader_headers, team, "受限文档库").status_code == 403
    assert _create_library(client, editor_headers, team, "允许编辑").status_code == 200
    assert _create_library(client, editor_headers, private_team, "越权编辑").status_code == 403
    assert client.get(
        f"{WORKSPACE}/teams/{private_team['id']}/libraries", headers=reader_headers
    ).status_code == 403

    assert require_team(db, reader["id"], team["id"])["role"] == "reader"
    assert require_library(db, reader["id"], library["id"], team["id"])["id"] == library["id"]
    with pytest.raises(APIError) as write_error:
        require_library(db, reader["id"], library["id"], team["id"], write=True)
    assert write_error.value.status == 403
    with pytest.raises(APIError):
        require_library(db, reader["id"], private_library["id"], team["id"])
    with pytest.raises(APIError):
        require_library(db, reader["id"], private_library["id"])
    with pytest.raises(APIError):
        require_library(db, owner["id"], library["id"], private_team["id"])

    _data(_update_role(client, admin_headers, team, editor, "reader"))
    assert _create_library(client, editor_headers, team, "角色变更后受限").status_code == 403
    _data(_update_role(client, owner_headers, team, reader, "normal"))
    assert require_library(
        db, reader["id"], library["id"], team["id"], write=True
    )["id"] == library["id"]


def test_library_counts_and_team_scoped_name_uniqueness(workspace):
    client, db = workspace
    _, headers = _create_account_and_login(client, "owner")
    team = _create_team(client, headers, "团队甲")
    other_team = _create_team(client, headers, "团队乙")
    library = _data(_create_library(client, headers, team, "产品手册"))
    other_library = _data(_create_library(client, headers, other_team, "产品手册"))
    assert _create_library(client, headers, team, " 产品手册 ").status_code == 409

    with db.transaction(write=True) as conn:
        for index, image_count in enumerate((0, 2, 3)):
            conn.execute(
                """
                INSERT INTO documents(
                    id, library_id, name, size, source_path, sha256,
                    image_count, created_at, updated_at
                ) VALUES (?, ?, ?, 10, ?, ?, ?, ?, ?)
                """,
                (new_id(), library["id"], f"manual{index}.pdf", f"test{index}",
                 str(index), image_count, now(), now()),
            )

    records = _data(client.get(
        f"{WORKSPACE}/teams/{team['id']}/libraries", headers=headers
    ))
    assert len(records) == 1
    assert records[0]["id"] == library["id"]
    assert records[0]["document_count"] == 3
    assert records[0]["image_count"] == 5
    assert records[0]["image_document_count"] == 2

    other = _data(client.get(
        f"{WORKSPACE}/teams/{other_team['id']}/libraries", headers=headers
    ))
    assert other[0]["id"] == other_library["id"]
    assert other[0]["document_count"] == 0


def test_admin_creates_member_accounts_and_public_registration_is_disabled(workspace):
    client, db = workspace
    root = initialize_admin(
        db, AccountDetails(account="root", nickname="管理员", password=PASSWORD)
    )
    with pytest.raises(APIError) as existing:
        initialize_admin(
            db, AccountDetails(account="second", nickname="第二个账号", password=PASSWORD)
        )
    assert existing.value.status == 409
    login = _data(client.post(f"{API}/auth/login", json={"account": root.account, "password": PASSWORD}))
    owner_headers = {"Authorization": f"Bearer {login['access_token']}"}
    team = _create_team(client, owner_headers, "成员管理")
    private_team = _create_team(client, owner_headers, "另一团队")
    endpoint = f"{WORKSPACE}/teams/{team['id']}/members"

    account = {
        "account": "  MEMBER ",
        "nickname": "成员一",
        "password": "member-password-123",
        "role": "reader",
    }
    assert client.post(f"{API}/users", json=account).status_code in {404, 405}
    assert client.post(endpoint, json=account).status_code == 401
    assert client.post(
        endpoint, headers=owner_headers, json={**account, "password": None}
    ).status_code == 400
    created = _data(client.post(endpoint, headers=owner_headers, json=account))
    assert created["account"] == "member"
    assert created["name"] == "成员一"
    assert created["role"] == "reader"
    assert "password" not in created

    session = _data(client.post(
        f"{API}/auth/login",
        json={"account": created["account"], "password": account["password"]},
    ))
    member_headers = {"Authorization": f"Bearer {session['access_token']}"}
    assert session["id"] == created["id"]
    teams = _data(client.get(f"{WORKSPACE}/teams", headers=member_headers))
    assert [(t["id"], t["role"]) for t in teams] == [(team["id"], "reader")]
    unauthorized = {**account, "account": "forbidden"}
    assert client.post(endpoint, headers=member_headers, json=unauthorized).status_code == 403
    assert client.post(
        f"{WORKSPACE}/teams/{private_team['id']}/members",
        headers=member_headers, json=unauthorized,
    ).status_code == 403

    private_endpoint = f"{WORKSPACE}/teams/{private_team['id']}/members"
    assert client.post(
        private_endpoint, headers=owner_headers,
        json={**account, "password": "changed-password-123"},
    ).status_code == 409
    added = _data(client.post(
        private_endpoint, headers=owner_headers,
        json={"account": created["account"], "role": "normal"},
    ))
    assert added["id"] == created["id"]
    assert added["role"] == "normal"
    assert client.post(
        f"{API}/auth/login", json={"account": created["account"], "password": "changed-password-123"}
    ).status_code == 400
    assert client.post(
        f"{API}/auth/login", json={"account": created["account"], "password": account["password"]}
    ).status_code == 200
    with db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 2
        assert conn.execute("SELECT COUNT(*) FROM users WHERE account = ?", ("forbidden",)).fetchone()[0] == 0


def test_account_login_without_email_format(workspace):
    client, db = workspace
    user = initialize_admin(
        db, AccountDetails(account="admin", nickname="管理员", password=PASSWORD)
    )
    for account in ("admin", "ADMIN"):
        profile = _data(client.post(
            f"{API}/auth/login", json={"account": account, "password": PASSWORD}
        ))
        assert profile["id"] == user.id
        assert profile["account"] == "admin"
    assert client.post(
        f"{API}/auth/login", json={"account": "admin", "password": "wrong-password"}
    ).status_code == 400


@pytest.mark.parametrize("version", [1, 2])
def test_account_schema_migration_preserves_existing_accounts(tmp_path, version):
    import sqlite3

    with sqlite3.connect(tmp_path / "workspace.sqlite3") as conn:
        conn.executescript(
            """
            CREATE TABLE users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                nickname TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            INSERT INTO users VALUES ('legacy', 'owner@example.com', '管理员', 'hash', 'today');
            INSERT INTO users VALUES ('member', 'member@example.com', '成员', 'hash', 'today');
            CREATE TABLE libraries (id TEXT PRIMARY KEY);
            CREATE TABLE documents (id TEXT PRIMARY KEY, name TEXT, chunk_count INTEGER NOT NULL DEFAULT 0, ingestion_status TEXT);
            CREATE TABLE chunks (document_id TEXT, embedding_model TEXT);
            CREATE TABLE test_membership (
                user_id TEXT NOT NULL REFERENCES users(id),
                role TEXT NOT NULL
            );
            INSERT INTO test_membership VALUES ('legacy', 'admin');
            """
        )
        if version == 2:
            conn.execute("ALTER TABLE users ADD COLUMN username TEXT COLLATE NOCASE")
            conn.execute("CREATE UNIQUE INDEX users_username ON users(username)")
            conn.execute("UPDATE users SET username = 'admin' WHERE id = 'legacy'")
        conn.execute(f"PRAGMA user_version={version}")
    db = Database(tmp_path)
    with db.transaction() as conn:
        expected_owner = "admin" if version == 2 else "owner@example.com"
        rows = conn.execute("SELECT id, account FROM users ORDER BY id").fetchall()
        assert [tuple(row) for row in rows] == [
            ("legacy", expected_owner), ("member", "member@example.com")
        ]
        assert tuple(conn.execute("SELECT user_id, role FROM test_membership").fetchone()) == ("legacy", "admin")
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 12
    Database(tmp_path)
    with db.transaction() as conn:
        assert conn.execute("SELECT account FROM users WHERE id = ?", ("legacy",)).fetchone()[0] == expected_owner
