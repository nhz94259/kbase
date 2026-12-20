"""Library ownership, scoped membership and roles."""
from __future__ import annotations
import sqlite3
from fastapi import APIRouter, Depends, Request

from ..core.common import APIError, new_id, now, ok
from ..core.database import database_from_request
from .accounts import User, current_user, clean_name, resolve_member
from .permissions import AdminRoles, EditorRoles, require_team_in_transaction, require_team_access, require_library_in_transaction
from .schemas import LibraryRoleUpdate, MemberInvite, ResourceName

router = APIRouter(prefix="/api/v1/knowledge-workspace")


@router.get("/teams/{team_id}/libraries")
def list_libraries(
    team_id: str, request: Request, user: User = Depends(current_user)
):
    with database_from_request(request).transaction() as conn:
        require_team_access(conn, user.id, team_id)
        rows = conn.execute(
            """
            SELECT l.id, l.team_id, l.name, l.description, l.updated_at,
                CASE WHEN m.role IN ('owner','admin') THEN m.role
                     ELSE COALESCE(lm.role,m.role) END AS role,
                COUNT(d.id) AS document_count,
                COALESCE(SUM(d.image_count), 0) AS image_count,
                COALESCE(SUM(CASE WHEN d.image_count > 0 THEN 1 ELSE 0 END), 0)
                    AS image_document_count
            FROM libraries l LEFT JOIN documents d ON d.library_id = l.id
            LEFT JOIN members m ON m.team_id=l.team_id AND m.user_id=?
            LEFT JOIN library_members lm ON lm.library_id=l.id AND lm.user_id=?
            WHERE l.team_id=? AND (m.user_id IS NOT NULL OR lm.user_id IS NOT NULL)
            GROUP BY l.id,m.role,lm.role ORDER BY l.updated_at DESC, l.id ASC
            """,
            (user.id, user.id, team_id),
        ).fetchall()
    return ok([dict(row) for row in rows])


@router.post("/teams/{team_id}/libraries")
def create_library(
    team_id: str,
    body: ResourceName,
    request: Request,
    user: User = Depends(current_user),
):
    library_id = new_id()
    name = clean_name(body.name)
    description = body.description.strip()
    timestamp = now()
    with database_from_request(request).transaction(write=True) as conn:
        membership = require_team_in_transaction(conn, user.id, team_id, EditorRoles)
        existing = conn.execute(
            "SELECT 1 FROM libraries WHERE team_id = ? AND name = ?",
            (team_id, name),
        ).fetchone()
        if existing is not None:
            raise APIError(409, "该团队下已存在同名文档库")
        conn.execute(
            """
            INSERT INTO libraries(id, team_id, name, description, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (library_id, team_id, name, description, timestamp, timestamp),
        )
    return ok(
        {
            "id": library_id,
            "team_id": team_id,
            "role": membership["role"],
            "name": name,
            "description": description,
            "document_count": 0,
            "image_count": 0,
            "image_document_count": 0,
            "updated_at": timestamp,
        }
    )


def _library_members(conn: sqlite3.Connection, team_id: str, library_id: str) -> list[dict]:
    rows = conn.execute(
        """SELECT u.id, u.nickname AS name, u.account, m.role AS team_role, lm.role AS library_role,
                  CASE WHEN m.role IN ('owner','admin') THEN m.role
                       ELSE COALESCE(lm.role,m.role) END AS role
           FROM users u
           LEFT JOIN members m ON m.user_id=u.id AND m.team_id=?
           LEFT JOIN library_members lm ON lm.user_id=u.id AND lm.library_id=?
           WHERE m.user_id IS NOT NULL OR lm.user_id IS NOT NULL
           ORDER BY CASE WHEN m.role='owner' THEN 0 WHEN m.role='admin' OR lm.role='admin' THEN 1
                         WHEN COALESCE(lm.role,m.role)='normal' THEN 2 ELSE 3 END, u.nickname, u.id""",
        (team_id, library_id),
    ).fetchall()
    return [dict(row) for row in rows]


def _check_library_member_manage(conn: sqlite3.Connection, team_id: str, member_id: str) -> None:
    role = conn.execute("SELECT role FROM members WHERE team_id=? AND user_id=?", (team_id, member_id)).fetchone()
    if role and role["role"] in AdminRoles:
        raise APIError(403, "团队管理员的知识库权限由团队角色决定")


@router.get("/teams/{team_id}/libraries/{library_id}/members")
def list_library_members(team_id: str, library_id: str, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction() as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        return ok(_library_members(conn, team_id, library_id))


@router.post("/teams/{team_id}/libraries/{library_id}/members")
def add_library_member(team_id: str, library_id: str, body: MemberInvite, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction(write=True) as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        member = resolve_member(conn, body)
        _check_library_member_manage(conn, team_id, member["id"])
        if conn.execute("SELECT 1 FROM library_members WHERE library_id=? AND user_id=?", (library_id, member["id"])).fetchone():
            raise APIError(409, "该成员已有知识库角色，请在列表调整")
        conn.execute("INSERT INTO library_members(library_id,user_id,role) VALUES(?,?,?)", (library_id, member["id"], body.role))
        return ok({**dict(member), "role": body.role})


@router.patch("/teams/{team_id}/libraries/{library_id}/members/{member_id}")
def change_library_member_role(team_id: str, library_id: str, member_id: str, body: LibraryRoleUpdate, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction(write=True) as conn:
        require_library_in_transaction(conn, user.id, library_id, team_id, AdminRoles)
        _check_library_member_manage(conn, team_id, member_id)
        if not any(member["id"] == member_id for member in _library_members(conn, team_id, library_id)):
            raise APIError(404, "知识库成员不存在")
        if body.role is None:
            conn.execute("DELETE FROM library_members WHERE library_id=? AND user_id=?", (library_id, member_id))
        else:
            conn.execute(
                """INSERT INTO library_members(library_id,user_id,role) VALUES(?,?,?)
                   ON CONFLICT(library_id,user_id) DO UPDATE SET role=excluded.role""",
                (library_id, member_id, body.role),
            )
        return ok({"id": member_id, "role": body.role})
