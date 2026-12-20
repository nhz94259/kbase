"""Authorized online evaluation runs and saved history."""
from __future__ import annotations
import json
from fastapi import APIRouter, Request
from pydantic import BaseModel

from ..access.accounts import current_user
from ..access.permissions import require_team_access
from ..core.common import APIError, new_id, now, ok
from .repository import evaluation_record, visible_record
from ..search.service import search_documents, verify_search_scope

router = APIRouter(prefix="/api/v1")


class EvaluationQuery(BaseModel):
    dataset_ids: list[str]
    query: str


@router.get("/knowledge-workspace/models")
def workspace_models(request: Request):
    current_user(request)
    return ok(request.app.state.models.info())


@router.post("/knowledge-workspace/teams/{team_id}/evaluations")
def run_evaluation(team_id: str, body: EvaluationQuery, request: Request):
    user = current_user(request)
    db = request.app.state.db
    query, libraries, results = search_documents(
        db, request.app.state.models, user.id, team_id, body.dataset_ids, body.query,
    )
    record_id = new_id()
    created_at = now()
    with db.transaction(write=True) as conn:
        verify_search_scope(conn, user.id, team_id, body.dataset_ids, results)
        team = conn.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()
        conn.execute(
            """
            INSERT INTO evaluations
                (id, user_id, team_id, query, dataset_ids, libraries, results, saved, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                record_id,
                user.id,
                team_id,
                query,
                json.dumps(body.dataset_ids, ensure_ascii=False),
                json.dumps(libraries, ensure_ascii=False),
                json.dumps(results, ensure_ascii=False),
                created_at,
            ),
        )
        row = conn.execute("SELECT * FROM evaluations WHERE id=?", (record_id,)).fetchone()
        return ok(evaluation_record(row, team["name"]))


@router.get("/knowledge-workspace/teams/{team_id}/evaluations")
def list_evaluations(team_id: str, request: Request):
    user = current_user(request)
    db = request.app.state.db
    with db.transaction() as conn:
        require_team_access(conn, user.id, team_id)
        team = conn.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()
        rows = conn.execute(
            """
            SELECT * FROM evaluations
            WHERE team_id=? AND user_id=? AND saved=1
            ORDER BY created_at DESC, id DESC
            """,
            (team_id, user.id),
        ).fetchall()
        return ok(
            [evaluation_record(row, team["name"]) for row in rows if visible_record(conn, row)]
        )


@router.patch("/knowledge-workspace/teams/{team_id}/evaluations/{record_id}")
def save_evaluation(team_id: str, record_id: str, request: Request):
    user = current_user(request)
    db = request.app.state.db
    with db.transaction(write=True) as conn:
        require_team_access(conn, user.id, team_id)
        row = conn.execute(
            "SELECT * FROM evaluations WHERE id=? AND user_id=? AND team_id=?",
            (record_id, user.id, team_id),
        ).fetchone()
        if row is None or not visible_record(conn, row):
            raise APIError(404, "评测记录不存在或已不可访问")
        conn.execute(
            "UPDATE evaluations SET saved=1 WHERE id=? AND user_id=? AND team_id=?",
            (record_id, user.id, team_id),
        )
        saved = conn.execute("SELECT * FROM evaluations WHERE id=?", (record_id,)).fetchone()
        team = conn.execute("SELECT name FROM teams WHERE id=?", (team_id,)).fetchone()
        return ok(evaluation_record(saved, team["name"]))
