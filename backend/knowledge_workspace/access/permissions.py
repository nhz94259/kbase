"""Effective roles and team/library authorization checks."""
from __future__ import annotations
import sqlite3
from collections.abc import Collection
from typing import Literal

from ..core.common import APIError
from ..core.database import Database


AdminRoles = frozenset({"owner", "admin"})


EditorRoles = AdminRoles | {"normal"}


MemberRoles = Literal["admin", "normal", "reader"]


def require_team_in_transaction(
    conn: sqlite3.Connection,
    user_id: str,
    team_id: str,
    roles: Collection[str] | None = None,
) -> sqlite3.Row:
    row = conn.execute(
        """
        SELECT t.*, m.role
        FROM teams t JOIN members m ON m.team_id = t.id
        WHERE t.id = ? AND m.user_id = ?
        """,
        (team_id, user_id),
    ).fetchone()
    if row is None or (roles is not None and row["role"] not in roles):
        raise APIError(403, "没有访问该团队或执行此操作的权限")
    return row


def require_team(
    db: Database,
    user_id: str,
    team_id: str,
    roles: Collection[str] | None = None,
) -> sqlite3.Row:
    """Verify current membership and, when provided, an allowed role."""
    with db.transaction() as conn:
        return require_team_in_transaction(conn, user_id, team_id, roles)


def require_team_access(
    conn: sqlite3.Connection, user_id: str, team_id: str,
) -> sqlite3.Row:
    row = conn.execute(
        """SELECT t.* FROM teams t
           WHERE t.id=? AND (
             EXISTS(SELECT 1 FROM members m WHERE m.team_id=t.id AND m.user_id=?)
             OR EXISTS(SELECT 1 FROM library_members lm JOIN libraries l ON l.id=lm.library_id
                       WHERE l.team_id=t.id AND lm.user_id=?)
           )""",
        (team_id, user_id, user_id),
    ).fetchone()
    if row is None:
        raise APIError(403, "没有访问该团队的权限")
    return row


def require_library_in_transaction(
    conn: sqlite3.Connection, user_id: str, library_id: str,
    team_id: str | None = None, roles: Collection[str] | None = None,
) -> sqlite3.Row:
    row = conn.execute(
        """SELECT l.*, CASE WHEN m.role IN ('owner','admin') THEN m.role
                    ELSE COALESCE(lm.role,m.role) END AS role
           FROM libraries l
           LEFT JOIN members m ON m.team_id=l.team_id AND m.user_id=?
           LEFT JOIN library_members lm ON lm.library_id=l.id AND lm.user_id=?
           WHERE l.id=?""",
        (user_id, user_id, library_id),
    ).fetchone()
    if (row is None or row["role"] is None
        or (team_id is not None and row["team_id"] != team_id)
        or (roles is not None and row["role"] not in roles)):
        raise APIError(403, "没有访问该知识库或执行此操作的权限")
    return row


def require_library(
    db: Database, user_id: str, library_id: str,
    team_id: str | None = None, write: bool = False,
) -> sqlite3.Row:
    """Check effective library permissions, including explicit library members."""
    with db.transaction() as conn:
        return require_library_in_transaction(conn, user_id, library_id, team_id, EditorRoles if write else None)
