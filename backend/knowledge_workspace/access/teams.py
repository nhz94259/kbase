"""Team creation and membership management."""
from __future__ import annotations
from fastapi import APIRouter, Depends, Request

from ..core.common import APIError, new_id, now, ok
from ..core.database import database_from_request
from .accounts import User, current_user, clean_name, resolve_member
from .permissions import AdminRoles, require_team_in_transaction
from .schemas import MemberInvite, ResourceName, RoleUpdate

router = APIRouter(prefix="/api/v1/knowledge-workspace")


@router.get("/teams")
def list_teams(request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction() as conn:
        rows = conn.execute(
            """
            SELECT t.id, t.name, t.description, COALESCE(m.role,'reader') AS role,
                m.user_id IS NOT NULL AS is_member,
                (SELECT COUNT(*) FROM members WHERE team_id = t.id) AS member_count
            FROM teams t LEFT JOIN members m ON t.id=m.team_id AND m.user_id=?
            WHERE m.user_id IS NOT NULL OR EXISTS(
                SELECT 1 FROM library_members lm JOIN libraries l ON l.id=lm.library_id
                WHERE l.team_id=t.id AND lm.user_id=?
            ) ORDER BY t.created_at ASC, t.id ASC
            """,
            (user.id, user.id),
        ).fetchall()
    return ok([{**dict(row), 'is_member': bool(row['is_member'])} for row in rows])


@router.post("/teams")
def create_team(
    body: ResourceName, request: Request, user: User = Depends(current_user)
):
    team_id = new_id()
    name = clean_name(body.name)
    description = body.description.strip()
    with database_from_request(request).transaction(write=True) as conn:
        conn.execute(
            """
            INSERT INTO teams(id, name, description, owner_id, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (team_id, name, description, user.id, now()),
        )
        conn.execute(
            "INSERT INTO members(team_id, user_id, role) VALUES (?, ?, 'owner')",
            (team_id, user.id),
        )
    return ok(
        {
            "id": team_id,
            "name": name,
            "description": description,
            "role": "owner",
            "is_member": True,
            "member_count": 1,
        }
    )


@router.get("/teams/{team_id}/members")
def list_members(team_id: str, request: Request, user: User = Depends(current_user)):
    with database_from_request(request).transaction() as conn:
        require_team_in_transaction(conn, user.id, team_id)
        rows = conn.execute(
            """
            SELECT u.id, u.nickname AS name, u.account, m.role
            FROM members m JOIN users u ON m.user_id = u.id
            WHERE m.team_id = ?
            ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1
                WHEN 'normal' THEN 2 ELSE 3 END, u.nickname, u.id
            """,
            (team_id,),
        ).fetchall()
    return ok([dict(row) for row in rows])


@router.post("/teams/{team_id}/members")
def add_member(
    team_id: str,
    body: MemberInvite,
    request: Request,
    user: User = Depends(current_user),
):
    with database_from_request(request).transaction(write=True) as conn:
        require_team_in_transaction(conn, user.id, team_id, AdminRoles)
        member = resolve_member(conn, body)
        existing = conn.execute(
            "SELECT role FROM members WHERE team_id = ? AND user_id = ?",
            (team_id, member["id"]),
        ).fetchone()
        if existing is not None:
            raise APIError(409, "该用户已经是团队成员")
        conn.execute(
            "INSERT INTO members(team_id, user_id, role) VALUES (?, ?, ?)",
            (team_id, member["id"], body.role),
        )
    return ok({**dict(member), "role": body.role})


@router.patch("/teams/{team_id}/members/{member_id}")
def change_member_role(
    team_id: str,
    member_id: str,
    body: RoleUpdate,
    request: Request,
    user: User = Depends(current_user),
):
    with database_from_request(request).transaction(write=True) as conn:
        require_team_in_transaction(conn, user.id, team_id, AdminRoles)
        member = conn.execute(
            """
            SELECT u.id, u.nickname AS name, u.account, m.role
            FROM members m JOIN users u ON m.user_id = u.id
            WHERE m.team_id = ? AND m.user_id = ?
            """,
            (team_id, member_id),
        ).fetchone()
        if member is None:
            raise APIError(404, "团队成员不存在")
        if member["role"] == "owner":
            raise APIError(403, "团队所有者角色不可修改")
        conn.execute(
            "UPDATE members SET role = ? WHERE team_id = ? AND user_id = ?",
            (body.role, team_id, member_id),
        )
    return ok({**dict(member), "role": body.role})
