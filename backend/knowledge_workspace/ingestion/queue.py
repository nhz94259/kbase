"""Durable document task ownership; all state transitions use the metadata transaction."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
import os
import sqlite3
import time

import numpy as np

from ..core.common import new_id, now
from ..core.database import Database
from ..algorithms.providers.capacity import TransientModelError, config_number


def schedule(conn: sqlite3.Connection, library_id: str, model: str, ids: list[str] | None = None) -> int:
    where = "library_id=? AND size>0 AND progress_msg<>'等待填写正文'"
    params = [library_id]
    if ids is not None:
        where += f" AND id IN ({','.join('?' for _ in ids)})"
        params.extend(ids)
        where += """ AND (ingestion_status IN ('UNSTART','CREATED','FAILED','STOPPED')
            OR (ingestion_status='COMPLETED' AND EXISTS (
                SELECT 1 FROM chunks WHERE document_id=documents.id AND embedding_model<>?
            )))"""
        params.append(model)
    else:
        where += " AND ingestion_status NOT IN ('SCHEDULED','RUNNING')"
    return conn.execute(
        f"""UPDATE documents SET ingestion_status='SCHEDULED',progress=0,progress_msg='等待解析',
            queue_priority=?,queued_at=?,retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,updated_at=?
            WHERE {where}""",
        (0 if ids is not None else -10, time.time(), now(), *params),
    ).rowcount


def reset_revision(conn: sqlite3.Connection, document_id: str, queued: bool) -> list[str]:
    staged = conn.execute("SELECT images_json FROM parsed_documents WHERE document_id=?", (document_id,)).fetchone()
    conn.execute("DELETE FROM parsed_documents WHERE document_id=?", (document_id,))
    conn.execute("DELETE FROM embedding_checkpoints WHERE document_id=?", (document_id,))
    conn.execute(
        """UPDATE documents SET ingestion_status=?,progress=0,progress_msg=?,
           queue_priority=10,queued_at=?,retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,index_target_model=NULL,ingestion_stage='parse'
           WHERE id=?""",
        ("SCHEDULED" if queued else "UNSTART", "等待解析" if queued else "等待填写正文", time.time(), document_id),
    )
    return [record["file_path"] for record in json.loads(staged["images_json"])] if staged else []


class DocumentQueue:
    def __init__(self, db: Database):
        self.db = db
        self.lease_seconds = config_number("WORKSPACE_INDEX_LEASE_SECONDS", 60, 0.3)
        self.max_retries = int(os.getenv("WORKSPACE_INDEX_MAX_RETRIES", "3"))
        self.retry_base = config_number("WORKSPACE_INDEX_RETRY_BASE_SECONDS", 2, 0.01)
        self.retry_max = config_number("WORKSPACE_INDEX_RETRY_MAX_SECONDS", 120, self.retry_base)
        if self.max_retries < 0:
            raise ValueError("WORKSPACE_INDEX_MAX_RETRIES must be nonnegative")

    def schedule_stale(self, model: str):
        with self.db.transaction(write=True) as conn:
            conn.execute(
                """UPDATE documents SET ingestion_status='SCHEDULED',progress=0,progress_msg='模型变更，等待重建',
                   queue_priority=-10,queued_at=?,retry_at=0,retry_count=0,updated_at=?,index_target_model=?
                   WHERE (ingestion_status='COMPLETED' OR (ingestion_status='FAILED'
                     AND COALESCE(index_target_model,'')<>?)) AND EXISTS (
                     SELECT 1 FROM chunks WHERE document_id=documents.id AND embedding_model<>?
                   )""",
                (time.time(), now(), model, model, model),
            )

    def claim(self, model: str, stage: str = "all"):
        with self.db.transaction(write=True) as conn:
            timestamp = time.time()
            conn.execute(
                """UPDATE documents SET ingestion_status='SCHEDULED',lease_token=NULL,lease_until=NULL,
                   progress_msg='任务领取已过期，等待恢复',retry_at=0
                   WHERE ingestion_status='RUNNING' AND (lease_until IS NULL OR lease_until<=?)""",
                (timestamp,),
            )
            row = conn.execute(
                """SELECT * FROM documents WHERE ingestion_status='SCHEDULED' AND retry_at<=?
                   AND (?='all' OR ingestion_stage=?)
                   ORDER BY queue_priority DESC,queued_at,id LIMIT 1""",
                (timestamp, stage, stage),
            ).fetchone()
            if row is None:
                return None
            token = new_id()
            conn.execute(
                """UPDATE documents SET ingestion_status='RUNNING',progress=?,progress_msg=?,
                   lease_token=?,lease_until=?,updated_at=?,index_target_model=? WHERE id=?""",
                (0.05 if row["ingestion_stage"]=="parse" else 0.35,
                 "正在解析文件" if row["ingestion_stage"]=="parse" else "正在向量化",
                 token, timestamp + self.lease_seconds, now(), model, row["id"]),
            )
            return {**dict(row), "lease_token": token, "index_target_model": model}

    @staticmethod
    def owns(conn, document) -> bool:
        return (
            conn.execute(
                """SELECT 1 FROM documents WHERE id=? AND revision=? AND lease_token=?
               AND ingestion_status='RUNNING' AND lease_until>?""",
                (document["id"], document["revision"], document["lease_token"], time.time()),
            ).fetchone()
            is not None
        )

    def heartbeat(self, document) -> bool:
        with self.db.transaction(write=True) as conn:
            result = conn.execute(
                """UPDATE documents SET lease_until=? WHERE id=? AND revision=? AND lease_token=?
                   AND ingestion_status='RUNNING' AND lease_until>?""",
                (time.time() + self.lease_seconds, document["id"], document["revision"], document["lease_token"], time.time()),
            )
            return result.rowcount == 1

    def progress(self, document, progress, message) -> bool:
        with self.db.transaction(write=True) as conn:
            if not self.owns(conn, document):
                return False
            conn.execute("UPDATE documents SET progress=?,progress_msg=?,updated_at=? WHERE id=?", (progress, message, now(), document["id"]))
            return True

    def fail(self, document, error, stage, detail):
        with self.db.transaction(write=True) as conn:
            if not self.owns(conn, document):
                return
            retries = document["retry_count"]
            if stage == "向量化" and isinstance(error, TransientModelError) and retries < self.max_retries:
                delay = max(error.retry_after, min(self.retry_max, self.retry_base * 2 ** min(retries, 20)))
                conn.execute(
                    """UPDATE documents SET ingestion_status='SCHEDULED',retry_count=?,retry_at=?,
                       progress_msg=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=?""",
                    (retries + 1, time.time() + delay, f"向量化暂时失败，等待第 {retries + 1} 次重试：{detail}", now(), document["id"]),
                )
            else:
                if not isinstance(error, TransientModelError):
                    conn.execute("DELETE FROM embedding_checkpoints WHERE document_id=?", (document["id"],))
                conn.execute(
                    """UPDATE documents SET ingestion_status='FAILED',retry_at=0,
                       progress_msg=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=?""",
                    (f"{stage}失败：{detail}", now(), document["id"]),
                )

    def store_parsed(self, document, chunks, images) -> bool:
        with self.db.transaction(write=True) as conn:
            if not self.owns(conn, document):
                return False
            conn.execute(
                """INSERT INTO parsed_documents(document_id,revision,chunks_json,images_json) VALUES(?,?,?,?)
                   ON CONFLICT(document_id) DO UPDATE SET revision=excluded.revision,
                   chunks_json=excluded.chunks_json,images_json=excluded.images_json""",
                (document["id"], document["revision"],
                 json.dumps([asdict(chunk) for chunk in chunks], ensure_ascii=False),
                 json.dumps([asdict(record) for record in images.records], ensure_ascii=False)),
            )
            conn.execute(
                """UPDATE documents SET ingestion_stage='embed',ingestion_status='SCHEDULED',
                   progress=0.35,progress_msg='解析完成，等待向量化',lease_token=NULL,lease_until=NULL,
                   retry_at=0,updated_at=? WHERE id=?""", (now(),document["id"]),
            )
            return True

    def load_parsed(self, document):
        with self.db.transaction() as conn:
            return conn.execute("SELECT chunks_json,images_json FROM parsed_documents WHERE document_id=? AND revision=?",
                                (document["id"],document["revision"])).fetchone()

    def checkpoints(self, document, model, chunks):
        """Return stored vectors for identical text at the same ordinal."""
        with self.db.transaction() as conn:
            rows = conn.execute(
                """SELECT ordinal,content_hash,vector,dimension FROM embedding_checkpoints
                   WHERE document_id=? AND revision=? AND model=?""",
                (document["id"], document["revision"], model),
            ).fetchall()
            vectors = {}
            for row in rows:
                i = row["ordinal"]
                if i < len(chunks) and row["content_hash"] == _digest(chunks[i].content):
                    vector = _decode(row["vector"], row["dimension"])
                    if vector is not None:
                        vectors[i] = vector
            if document["published_revision"] is not None and document["published_revision"] != document["revision"]:
                for row in conn.execute("SELECT ordinal,content,embedding,embedding_dim FROM chunks WHERE document_id=? AND embedding_model=?", (document["id"], model)):
                    i = row["ordinal"]
                    if i not in vectors and i < len(chunks) and row["content"] == chunks[i].content:
                        vector = _decode(row["embedding"], row["embedding_dim"])
                        if vector is not None:
                            vectors[i] = vector
            return vectors

    def checkpoint(self, document, model, chunks, vectors: dict[int, np.ndarray]) -> bool:
        with self.db.transaction(write=True) as conn:
            if not self.owns(conn, document):
                return False
            conn.executemany(
                """INSERT INTO embedding_checkpoints(document_id,revision,model,ordinal,content_hash,vector,dimension)
                   VALUES(?,?,?,?,?,?,?) ON CONFLICT(document_id,revision,model,ordinal) DO UPDATE SET content_hash=excluded.content_hash,vector=excluded.vector,dimension=excluded.dimension""",
                [(document["id"], document["revision"], model, i, _digest(chunks[i].content), vector.astype("<f4", copy=False).tobytes(), len(vector)) for i, vector in vectors.items()],
            )
            return True


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _decode(blob, dimension):
    if dimension <= 0 or len(blob) != dimension * 4:
        return None
    vector = np.frombuffer(blob, dtype="<f4")
    return vector if np.isfinite(vector).all() and np.linalg.norm(vector) > 0 else None
