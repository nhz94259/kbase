"""Library-scoped indexed passage reads and result authorization."""

from __future__ import annotations
import sqlite3
from collections.abc import Sequence

from ..access.permissions import require_library_in_transaction
from ..core.common import APIError


def placeholders(items: Sequence) -> str:
    return ",".join("?" for _ in items)


def read_libraries(
    conn: sqlite3.Connection,
    user_id: str,
    team_id: str,
    library_ids: list[str],
) -> list[dict]:
    if not library_ids or len(set(library_ids)) != len(library_ids):
        raise APIError(400, "请选择一个或多个不同的文档库")
    libraries = []
    for library_id in library_ids:
        library = require_library_in_transaction(conn, user_id, library_id, team_id)
        libraries.append({"id": library["id"], "name": library["name"]})
    return libraries


def read_chunks(conn: sqlite3.Connection, library_ids: list[str]) -> list[sqlite3.Row]:
    return conn.execute(
        f"""
        SELECT c.id, c.document_id, c.content, c.page, c.positions, c.image_refs,
               c.embedding, c.embedding_dim, c.embedding_model,
               COALESCE(d.published_name,d.name) AS document_name, d.library_id, l.name AS library_name
        FROM chunks c
        JOIN documents d ON d.id = c.document_id
        JOIN libraries l ON l.id = d.library_id
        WHERE d.published_revision IS NOT NULL
          AND d.library_id IN ({placeholders(library_ids)})
        ORDER BY l.id, d.id, c.ordinal, c.id
        """,
        library_ids,
    ).fetchall()


def documents_visible(conn: sqlite3.Connection, library_ids: list[str], document_ids: set[str]) -> bool:
    if not document_ids:
        return True
    visible = conn.execute(
        f"""
        SELECT id FROM documents
        WHERE id IN ({placeholders(tuple(document_ids))})
          AND library_id IN ({placeholders(library_ids)})
        """,
        (*document_ids, *library_ids),
    ).fetchall()
    return len(visible) == len(document_ids)


def current_hits_visible(conn: sqlite3.Connection, library_ids: list[str], chunk_ids: set[str]) -> bool:
    if not chunk_ids:
        return True
    count = conn.execute(
        f"""SELECT COUNT(*) FROM chunks c JOIN documents d ON d.id=c.document_id
            WHERE c.id IN ({placeholders(tuple(chunk_ids))})
              AND d.library_id IN ({placeholders(library_ids)})
              AND d.published_revision IS NOT NULL""",
        (*chunk_ids, *library_ids),
    ).fetchone()[0]
    return count == len(chunk_ids)
