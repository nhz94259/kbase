"""Library-scoped, read-only credentials for external retrieval."""

from datetime import datetime, timedelta, timezone
import hashlib
import secrets
import sqlite3
from typing import Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from ..core.common import APIError, new_id, now, ok
from ..core.database import database_from_request
from .accounts import User, current_user
from .permissions import AdminRoles, require_library_in_transaction

router = APIRouter(prefix="/api/v1/knowledge-workspace")
TOKEN_PREFIX = "kb_"

TokenMetadata = "id, name, token_hint, created_at, expires_at, revoked_at"


class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    expires_in_days: Literal[30, 90, 365] | None = 90


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def is_library_token(request: Request) -> bool:
    authorization = request.headers.get("Authorization", "").strip()
    token = authorization[7:].strip()
    return authorization.lower().startswith("bearer ") and token.startswith(TOKEN_PREFIX) and len(token) == len(TOKEN_PREFIX) + 43


def library_token_hash(request: Request) -> str:
    if not is_library_token(request):
        raise APIError(401, "请提供知识库 API Token")
    return _hash(request.headers["Authorization"].strip()[7:].strip())


def require_library_token(
    conn: sqlite3.Connection,
    token_hash: str,
    team_id: str | None = None,
    library_id: str | None = None,
) -> sqlite3.Row:
    row = conn.execute(
        """SELECT lt.id AS token_id,l.id,l.name,l.team_id
           FROM library_tokens lt JOIN libraries l ON l.id=lt.library_id
           WHERE lt.token_hash=? AND lt.revoked_at IS NULL
             AND (lt.expires_at IS NULL OR lt.expires_at>?)""",
        (token_hash, now()),
    ).fetchone()
    if row is None:
        raise APIError(401, "知识库 API Token 无效、已过期或已撤销")
    if (team_id is not None and row["team_id"] != team_id) or (library_id is not None and row["id"] != library_id):
        raise APIError(403, "该 Token 无权访问所选知识库")
    return row


@router.get("/teams/{team_id}/libraries/{library_id}/tokens")
def list_tokens(team_id: str, library_id: str, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction() as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        rows = conn.execute(
            f"SELECT {TokenMetadata} FROM library_tokens WHERE library_id=? ORDER BY created_at DESC,id DESC",
            (library_id,),
        ).fetchall()
    return ok([dict(row) for row in rows])


@router.post("/teams/{team_id}/libraries/{library_id}/tokens")
def create_token(
    team_id: str,
    library_id: str,
    body: TokenCreate,
    request: Request,
    response: Response,
    user: User = Depends(current_user),
):
    name = body.name.strip()
    if not name:
        raise APIError(400, "Token 名称不能为空")
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    token_id = new_id()
    timestamp = now()
    expires_at = (datetime.now(timezone.utc) + timedelta(days=body.expires_in_days)).isoformat(timespec="seconds") if body.expires_in_days is not None else None
    with database_from_request(request).transaction(write=True) as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        conn.execute(
            """INSERT INTO library_tokens
               (id,library_id,name,token_hash,token_hint,created_by,created_at,expires_at)
               VALUES(?,?,?,?,?,?,?,?)""",
            (token_id, library_id, name, _hash(token), token[:10] + "…" + token[-4:], user.id, timestamp, expires_at),
        )
        row = conn.execute(f"SELECT {TokenMetadata} FROM library_tokens WHERE id=?", (token_id,)).fetchone()
    response.headers["Cache-Control"] = "no-store"
    return ok({**dict(row), "token": token})


@router.delete("/teams/{team_id}/libraries/{library_id}/tokens/{token_id}")
def revoke_token(team_id: str, library_id: str, token_id: str, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction(write=True) as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        result = conn.execute(
            "UPDATE library_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND library_id=?",
            (now(), token_id, library_id),
        )
        if result.rowcount != 1:
            raise APIError(404, "Token 不存在")
    return ok()
