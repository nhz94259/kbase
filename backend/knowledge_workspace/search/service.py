"""Shared authorized query service for API retrieval and saved evaluations."""

from __future__ import annotations
import json
import sqlite3
from collections.abc import Sequence
import numpy as np

from ..access.permissions import require_team_access
from ..algorithms.pipeline import FINAL_RESULT_LIMIT, rank_passages
from ..core.common import APIError
from ..core.database import Database
from .repository import current_hits_visible, read_chunks, read_libraries


def _result(row: sqlite3.Row, score: float) -> dict:
    refs = json.loads(row["image_refs"] or "[]")
    result = {
        "id": row["id"],
        "document_id": row["document_id"],
        "document_name": row["document_name"],
        "library_id": row["library_id"],
        "library_name": row["library_name"],
        "snippet": row["content"],
        "score": score,
    }
    if row["page"] is not None:
        result["page"] = row["page"]
    if row["positions"]:
        result["positions"] = json.loads(row["positions"])
    if refs:
        result["image_refs"] = refs
        result["image_id"] = refs[0]["image_id"]
        result["image"] = refs[0].get("caption") or "关联图片"
    return result


def retrieve(models, query: str, rows: Sequence[sqlite3.Row], top_k: int = FINAL_RESULT_LIMIT) -> list[dict]:
    if not rows:
        return []
    if any(row["embedding_model"] != models.embedding_model for row in rows):
        raise APIError(409, "所选文档使用了不同的向量模型，请重新解析后再进行评测")
    query_vector = np.asarray(models.embed_query(query), dtype=np.float32)
    if query_vector.ndim != 1 or not query_vector.size or not np.isfinite(query_vector).all():
        raise APIError(503, "查询向量无效，请检查模型配置")
    dim = len(query_vector)
    embeddings: list[np.ndarray] = []
    for row in rows:
        if row["embedding"] is None or row["embedding_dim"] != dim or len(row["embedding"]) != dim * np.dtype(np.float32).itemsize:
            raise APIError(409, "索引向量与当前模型不兼容，请重新解析文档")
        vector = np.frombuffer(row["embedding"], dtype="<f4")
        if not np.isfinite(vector).all():
            raise APIError(409, "索引中存在无效向量，请重新解析文档")
        embeddings.append(vector)
    texts = [row["content"] for row in rows]
    ranked = rank_passages(models, query, query_vector, np.stack(embeddings), texts, top_k)
    return [_result(rows[index], float(score)) for index, score in ranked]


def validate_query(query: str) -> str:
    query = query.strip()
    if not query or len(query) > 500:
        raise APIError(400, "查询内容必须包含 1 至 500 个字符")
    return query


def search_documents(db: Database, models, user_id: str, team_id: str, dataset_ids: list[str], query: str, top_k: int = FINAL_RESULT_LIMIT):
    query = validate_query(query)
    with db.transaction() as conn:
        require_team_access(conn, user_id, team_id)
        libraries = read_libraries(conn, user_id, team_id, dataset_ids)
        rows = read_chunks(conn, dataset_ids)
    # Model inference is intentionally outside the metadata transaction.
    results = retrieve(models, query, rows, top_k)
    return query, libraries, results


def verify_search_scope(conn: sqlite3.Connection, user_id: str, team_id: str, dataset_ids: list[str], results: list[dict]) -> None:
    require_team_access(conn, user_id, team_id)
    read_libraries(conn, user_id, team_id, dataset_ids)
    if not current_hits_visible(conn, dataset_ids, {result["id"] for result in results}):
        raise APIError(409, "评测期间文档发生变化，请重新查询")
