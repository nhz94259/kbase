"""Persisted, restart-safe document indexing worker."""

from __future__ import annotations
import json
import logging
import os
import threading
from typing import TYPE_CHECKING, Any
import numpy as np

from ..core.common import new_id, now
from .chunking import make_chunks
from .parsers import ImageStore, extract_blocks
from .types import ParsedChunk, ImageRecord
from .queue import DocumentQueue

if TYPE_CHECKING:
    from ..core.database import Database
    from ..algorithms.model_service import ModelService

logger = logging.getLogger(__name__)


EMBED_BATCH_SIZE = 24


class JobWorker:
    """One persisted queue with transactional claims and atomic index publication."""

    def __init__(self, db: Database, models: ModelService, stage: str = "all"):
        if stage not in ("all", "parse", "embed"):
            raise ValueError("Invalid ingestion worker role")
        self.stage = stage
        self.db = db
        self.models = models
        self._stop = threading.Event()
        self._wake = threading.Event()
        self.queue = DocumentQueue(db)
        count_setting = ("WORKSPACE_INDEX_WORKERS" if stage == "all"
                         else f"WORKSPACE_{stage.upper()}_WORKERS")
        self.worker_count = int(os.getenv(count_setting, os.getenv("WORKSPACE_INDEX_WORKERS", "1")))
        if self.worker_count < 1:
            raise ValueError(f"{count_setting} must be positive")
        self._threads: list[threading.Thread] = []

    def start(self) -> None:
        if any(thread.is_alive() for thread in self._threads):
            return
        self._stop.clear()
        self.queue.schedule_stale(self.models.embedding_model)
        self._threads = [threading.Thread(target=self._run, name=f"document-{self.stage}-{i}", daemon=True) for i in range(self.worker_count)]
        for thread in self._threads:
            thread.start()

    def notify(self) -> None:
        self._wake.set()

    def request_stop(self) -> None:
        self._stop.set()
        self._wake.set()

    def stop(self) -> None:
        self.request_stop()
        for thread in self._threads:
            thread.join(timeout=30)

    def _heartbeat(self, document, done):
        while not done.wait(self.queue.lease_seconds / 3):
            try:
                if not self.queue.heartbeat(document):
                    return
            except Exception:
                logger.exception("索引任务心跳失败")

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                document = self.queue.claim(self.models.embedding_model, self.stage)
                if document is not None:
                    done = threading.Event()
                    heartbeat = threading.Thread(target=self._heartbeat, args=(document, done), daemon=True)
                    heartbeat.start()
                    try:
                        self.process_document(document)
                    finally:
                        done.set()
                        heartbeat.join()
                    continue
            except Exception:
                logger.exception("文档任务队列读取失败")
            self._wake.wait(timeout=0.25)
            self._wake.clear()

    def process_document(self, document: dict[str, Any]) -> None:
        """Parse and embed the claimed document outside the metadata lock."""
        document_id = document["id"]
        images = ImageStore(self.db.images, document_id)
        stage = "解析" if document["ingestion_stage"] == "parse" else "向量化"
        parsing = stage == "解析"
        try:
            if parsing:
                source = (self.db.files / document["source_path"]).resolve()
                if not source.is_relative_to(self.db.files.resolve()) or not source.is_file():
                    raise ValueError("原始文件不存在")
                blocks = extract_blocks(source, document["name"], images)
                chunks = make_chunks(blocks)
                if not self.queue.store_parsed(document, chunks, images):
                    images.cleanup()
                return
            artifact = self.queue.load_parsed(document)
            if artifact is None:
                raise ValueError("解析结果不存在")
            chunks = [ParsedChunk(**item) for item in json.loads(artifact["chunks_json"])]
            images.records = [ImageRecord(**item) for item in json.loads(artifact["images_json"])]
            model_name = document["index_target_model"]
            cached = self.queue.checkpoints(document, model_name, chunks)
            vectors: list[np.ndarray] = []
            for start in range(0, len(chunks), EMBED_BATCH_SIZE):
                indices = list(range(start, min(start + EMBED_BATCH_SIZE, len(chunks))))
                missing = [i for i in indices if i not in cached]
                if missing:
                    vector_batch = np.asarray(self.models.embed([chunks[i].content for i in missing]), dtype=np.float32)
                    if (
                        vector_batch.ndim != 2
                        or vector_batch.shape[0] != len(missing)
                        or vector_batch.shape[1] < 1
                        or not np.isfinite(vector_batch).all()
                        or np.any(np.linalg.norm(vector_batch, axis=1) == 0)
                    ):
                        raise ValueError("模型没有返回有效的文档向量")
                    vector_batch = vector_batch / np.linalg.norm(vector_batch, axis=1, keepdims=True)
                    generated = dict(zip(missing, vector_batch))
                    if not self.queue.checkpoint(document, model_name, chunks, generated):
                        return
                    cached.update(generated)
                vectors.extend(cached[i] for i in indices)
                completed = len(vectors)
                if not self.queue.progress(document, 0.35 + 0.55 * completed / len(chunks), f"已向量化 {completed}/{len(chunks)} 个片段"):
                    return
            if self.models.embedding_model != model_name:
                raise ValueError("向量模型已变更，请重新解析文件")
            if len({len(vector) for vector in vectors}) != 1:
                raise ValueError("模型生成了不一致的向量维度")
            stage = "建立索引"
            self._publish(document, chunks, vectors, images, model_name)
        except Exception as exc:
            if parsing:
                images.cleanup()
            logger.exception("文档 %s %s失败", document_id, stage)
            detail = str(exc).replace(str(self.db.files), "文档存储").replace(str(self.db.images), "图像存储")[:300]
            self.queue.fail(document, exc, stage, detail or "未知错误")
        finally:
            # An edited document can replace the source while this revision is running.
            with self.db.transaction() as conn:
                current = conn.execute("SELECT source_path FROM documents WHERE id=?", (document_id,)).fetchone()
            if current and current["source_path"] != document["source_path"]:
                try:
                    old_source = (self.db.files / document["source_path"]).resolve()
                    if old_source.is_relative_to(self.db.files.resolve()):
                        old_source.unlink(missing_ok=True)
                except OSError:
                    logger.warning("无法移除已替换的文档原件")

    def _publish(
        self,
        document: dict[str, Any],
        chunks: list[ParsedChunk],
        vectors: list[np.ndarray],
        images: ImageStore,
        model_name: str,
    ) -> bool:
        timestamp = now()
        document_id, library_id, revision = document["id"], document["library_id"], document["revision"]
        with self.db.transaction(write=True) as conn:
            if not self.queue.owns(conn, document):
                return False
            old_files = conn.execute("SELECT file_path FROM images WHERE document_id=?", (document_id,)).fetchall()
            conn.execute("DELETE FROM chunks WHERE document_id=?", (document_id,))
            conn.execute("DELETE FROM images WHERE document_id=?", (document_id,))
            conn.executemany(
                """INSERT INTO images(id,document_id,file_path,mime_type,page,caption,positions)
                   VALUES(?,?,?,?,?,?,?)""",
                [(record.id, document_id, record.file_path, record.mime_type, record.page, record.caption, json.dumps(record.positions, ensure_ascii=False)) for record in images.records],
            )
            conn.executemany(
                """INSERT INTO chunks(id,document_id,ordinal,content,page,positions,image_refs,embedding,embedding_dim,embedding_model)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                [
                    (
                        new_id(),
                        document_id,
                        ordinal,
                        chunk.content,
                        chunk.page,
                        json.dumps(chunk.positions, ensure_ascii=False),
                        json.dumps(chunk.image_refs, ensure_ascii=False),
                        vector.astype("<f4", copy=False).tobytes(),
                        len(vector),
                        model_name,
                    )
                    for ordinal, (chunk, vector) in enumerate(zip(chunks, vectors))
                ],
            )
            updated = conn.execute(
                """UPDATE documents SET ingestion_status='COMPLETED',progress=1,progress_msg='解析及向量化完成',
                   chunk_count=?,image_count=?,updated_at=?,published_revision=revision,published_name=name,
                   retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,ingestion_stage='parse' WHERE id=? AND revision=? AND ingestion_status='RUNNING'""",
                (len(chunks), len(images.records), timestamp, document_id, revision),
            )
            if updated.rowcount != 1:
                raise ValueError("文档任务状态已变更，未发布索引")
            conn.execute("DELETE FROM embedding_checkpoints WHERE document_id=?", (document_id,))
            conn.execute("DELETE FROM parsed_documents WHERE document_id=?", (document_id,))
            conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (timestamp, library_id))
        # Old image files cannot be referenced after the commit. A failed removal
        # is a cleanup issue rather than an ingestion/indexing failure.
        for row in old_files:
            try:
                (self.db.images / row["file_path"]).unlink(missing_ok=True)
            except OSError:
                logger.warning("无法删除旧图像：%s", row["file_path"])
        return True
