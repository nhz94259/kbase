"""Persist and authorize saved evaluation snapshots."""
from __future__ import annotations
import json
import sqlite3

from ..core.common import APIError
from ..search.repository import read_libraries, documents_visible


def evaluation_record(row: sqlite3.Row, team_name: str) -> dict:
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "team_id": row["team_id"],
        "team_name": team_name,
        "libraries": json.loads(row["libraries"]),
        "query": row["query"],
        "results": json.loads(row["results"]),
        "saved": bool(row["saved"]),
    }


def visible_record(conn: sqlite3.Connection, row: sqlite3.Row) -> bool:
    """Do not return a stored snapshot if its sources have left the scope."""
    library_ids = json.loads(row["dataset_ids"])
    try:
        read_libraries(conn, row["user_id"], row["team_id"], library_ids)
    except APIError:
        return False
    document_ids = {result["document_id"] for result in json.loads(row["results"])}
    return documents_visible(conn, library_ids, document_ids)
