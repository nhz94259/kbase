"""Access-controlled comments and document reactions."""
from __future__ import annotations
from typing import Annotated
from fastapi import APIRouter, Depends, Query, Request

from ..access.accounts import User, current_user
from ..access.permissions import AdminRoles, EditorRoles, require_library_in_transaction
from ..core.common import APIError, new_id, now, ok
from ..core.database import database_from_request
from .repository import get_document
from .schemas import CommentCreate, DocumentReaction

router = APIRouter(prefix="/api/v1")


def _discussion_access(conn, request, user, library_id, document_id, write=False):
    team_id = request.headers.get("X-Knowledge-Workspace-Team")
    if not team_id:
        raise APIError(403, "请先选择要访问的团队")
    library = require_library_in_transaction(conn, user.id, library_id, team_id, EditorRoles if write else None)
    get_document(conn, library_id, document_id)
    return library["role"]


@router.get("/datasets/{library_id}/documents/{document_id}/discussion")
def read_discussion(library_id: str, document_id: str, request: Request,
                    user: Annotated[User, Depends(current_user)], page: Annotated[int, Query(ge=1)] = 1):
    with database_from_request(request).transaction() as conn:
        role = _discussion_access(conn, request, user, library_id, document_id)
        comments = conn.execute(
            """SELECT c.id,c.user_id,u.nickname AS author,c.content,c.created_at
               FROM document_comments c JOIN users u ON u.id=c.user_id
               WHERE c.document_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT 50 OFFSET ?""",
            (document_id, (page - 1) * 50),
        ).fetchall()
        count = conn.execute("SELECT COUNT(*) FROM document_comments WHERE document_id=?", (document_id,)).fetchone()[0]
        likes = conn.execute("SELECT COUNT(*) FROM document_likes WHERE document_id=?", (document_id,)).fetchone()[0]
        liked = conn.execute("SELECT 1 FROM document_likes WHERE document_id=? AND user_id=?", (document_id, user.id)).fetchone() is not None
    return ok({"comments": [{**dict(c), "can_delete": role in AdminRoles or (role in EditorRoles and c["user_id"] == user.id)} for c in comments],
               "comment_count": count, "like_count": likes, "liked": liked})


@router.post("/datasets/{library_id}/documents/{document_id}/comments")
def post_comment(library_id: str, document_id: str, body: CommentCreate, request: Request,
                 user: Annotated[User, Depends(current_user)]):
    content = body.content.strip()
    if not content:
        raise APIError(400, "评论不能为空")
    comment_id = new_id()
    with database_from_request(request).transaction(write=True) as conn:
        _discussion_access(conn, request, user, library_id, document_id, write=True)
        conn.execute("INSERT INTO document_comments(id,document_id,user_id,content,created_at) VALUES(?,?,?,?,?)",
                     (comment_id, document_id, user.id, content, now()))
    return ok({"id": comment_id})


@router.delete("/datasets/{library_id}/documents/{document_id}/comments/{comment_id}")
def delete_comment(library_id: str, document_id: str, comment_id: str, request: Request,
                   user: Annotated[User, Depends(current_user)]):
    with database_from_request(request).transaction(write=True) as conn:
        role = _discussion_access(conn, request, user, library_id, document_id, write=True)
        comment = conn.execute("SELECT user_id FROM document_comments WHERE id=? AND document_id=?", (comment_id, document_id)).fetchone()
        if comment is None:
            raise APIError(404, "评论不存在")
        if role not in AdminRoles and comment["user_id"] != user.id:
            raise APIError(403, "仅可删除自己的评论")
        conn.execute("DELETE FROM document_comments WHERE id=? AND document_id=?", (comment_id, document_id))
    return ok({"deleted": True})


@router.put("/datasets/{library_id}/documents/{document_id}/like")
def like_document(library_id: str, document_id: str, body: DocumentReaction, request: Request,
                  user: Annotated[User, Depends(current_user)]):
    with database_from_request(request).transaction(write=True) as conn:
        _discussion_access(conn, request, user, library_id, document_id, write=True)
        if body.liked:
            conn.execute("INSERT INTO document_likes(document_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING", (document_id, user.id))
        else:
            conn.execute("DELETE FROM document_likes WHERE document_id=? AND user_id=?", (document_id, user.id))
    return ok({"liked": body.liked})
