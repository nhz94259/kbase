"""Provision accounts and authenticate browser sessions."""
from __future__ import annotations
import hashlib
import hmac
import secrets
import sqlite3
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, Request, Response

from ..core.common import APIError, new_id, now, ok
from ..core.database import Database, database_from_request
from .schemas import AccountDetails, Credentials, MemberInvite, UserSettings

router = APIRouter(prefix="/api/v1")


PasswordIterations = 480_000


SessionLifetime = timedelta(days=7)


@dataclass(frozen=True)
class User:
    id: str
    account: str
    nickname: str


def clean_name(value: str) -> str:
    name = value.strip()
    if not name:
        raise APIError(400, "名称不能为空")
    return name


def normalize_account(account: str) -> str:
    normalized = account.strip().lower()
    if not normalized:
        raise APIError(400, "账号不能为空")
    return normalized


def _password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PasswordIterations
    )
    return f"pbkdf2_sha256${PasswordIterations}${salt.hex()}${digest.hex()}"


# Missing accounts take the same password-verification path as real accounts.
_DummyHash = _password_hash("workspace-password-verification")


def _verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, iterations, salt, expected = encoded.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt), int(iterations)
        )
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False


def _session_token(request: Request) -> str:
    value = request.headers.get("Authorization", "").strip()
    token = value[7:].strip() if value.lower().startswith("bearer ") else value
    if not token:
        raise APIError(401, "请先登录")
    return token


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def user_from_row(row: sqlite3.Row) -> User:
    return User(id=row["id"], account=row["account"], nickname=row["nickname"])


def _profile(user: User) -> dict:
    return {**asdict(user), "avatar": None}


def current_user(request: Request) -> User:
    """Authenticate the opaque browser token against an unexpired session."""
    token_hash = hash_session_token(_session_token(request))
    with database_from_request(request).transaction() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.account, u.nickname
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ?
            """,
            (token_hash, now()),
        ).fetchone()
    if row is None:
        raise APIError(401, "登录已过期，请重新登录")
    return user_from_row(row)


def insert_account(conn: sqlite3.Connection, details: AccountDetails) -> User:
    user = User(
        id=new_id(),
        account=normalize_account(details.account),
        nickname=clean_name(details.nickname),
    )
    try:
        conn.execute(
            """
            INSERT INTO users(id, account, nickname, password_hash, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (user.id, user.account, user.nickname, _password_hash(details.password), now()),
        )
    except sqlite3.IntegrityError as exc:
        raise APIError(409, "该账号已存在") from exc
    return user


def initialize_admin(db: Database, account: AccountDetails) -> User:
    """Provision the first operator in an empty workspace from the local CLI."""
    with db.transaction(write=True) as conn:
        if conn.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None:
            raise APIError(409, "系统已有账号，请由团队管理员在成员管理中添加成员")
        return insert_account(conn, account)


def resolve_member(conn: sqlite3.Connection, body: MemberInvite) -> sqlite3.Row | dict:
    account = normalize_account(body.account)
    creating = body.nickname is not None or body.password is not None
    if creating and (body.nickname is None or body.password is None):
        raise APIError(400, "创建成员账号需要填写姓名和初始密码")
    member = conn.execute(
        "SELECT id, nickname AS name, account FROM users WHERE account = ?", (account,)
    ).fetchone()
    if creating:
        if member is not None:
            raise APIError(409, "该账号已存在，请选择添加已有账号")
        created = insert_account(
            conn, AccountDetails(
                account=account, nickname=body.nickname, password=body.password
            )
        )
        member = {"id": created.id, "name": created.nickname, "account": created.account}
    elif member is None:
        raise APIError(404, "该账号不存在，请选择新建成员账号")
    return member


@router.post("/auth/login")
def login(body: Credentials, request: Request, response: Response):
    identifier = body.account.strip().lower()
    db = database_from_request(request)
    with db.transaction() as conn:
        row = conn.execute(
            "SELECT id, account, nickname, password_hash FROM users WHERE account = ?",
            (identifier,),
        ).fetchone()
    encoded = row["password_hash"] if row else _DummyHash
    if not _verify_password(body.password, encoded) or row is None:
        raise APIError(400, "账号或密码不正确")

    user = user_from_row(row)
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + SessionLifetime).isoformat(timespec="seconds")
    with db.transaction(write=True) as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now(),))
        conn.execute(
            "INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)",
            (hash_session_token(token), user.id, expires),
        )
    response.headers["Authorization"] = f"Bearer {token}"
    return ok({**_profile(user), "access_token": token})


@router.post("/auth/logout")
def logout(request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction(write=True) as conn:
        conn.execute(
            "DELETE FROM sessions WHERE token_hash = ? AND user_id = ?",
            (hash_session_token(_session_token(request)), user.id),
        )
    return ok(None)


@router.get("/users/me")
def me(user: User = Depends(current_user)):
    return ok(_profile(user))


@router.patch("/users/me")
def update_me(
    body: UserSettings, request: Request, user: User = Depends(current_user)
):
    if body.nickname is not None:
        nickname = clean_name(body.nickname)
        with database_from_request(request).transaction(write=True) as conn:
            conn.execute(
                "UPDATE users SET nickname = ? WHERE id = ?", (nickname, user.id)
            )
        user = User(id=user.id, account=user.account, nickname=nickname)
    return ok(_profile(user))
