"""Document and query vectorization with local or remote embedding models."""

from __future__ import annotations

import logging
import os
import numpy as np

from ..core.common import APIError
from .providers.runtime import ModelEndpoint, ModelRuntime

logger = logging.getLogger(__name__)


def normalize_embeddings(vectors: np.ndarray, count: int) -> np.ndarray:
    vectors = np.asarray(vectors, dtype=np.float32)
    if vectors.ndim != 2 or vectors.shape[0] != count or vectors.shape[1] == 0 or not np.isfinite(vectors).all():
        raise APIError(503, "向量模型返回了不完整或无效的向量")
    norm = np.linalg.norm(vectors, axis=1, keepdims=True)
    if (norm == 0).any() or not np.isfinite(norm).all():
        raise APIError(503, "向量模型返回了无效长度的向量")
    return np.ascontiguousarray(vectors / norm, dtype=np.float32)


def _encode(endpoint: ModelEndpoint, texts: list[str], batch_size: int) -> np.ndarray:
    if not texts:
        return np.empty((0, 0), dtype=np.float32)
    try:
        if endpoint.url:
            batches = []
            for offset in range(0, len(texts), batch_size):
                batch = texts[offset : offset + batch_size]
                response = endpoint.post("embeddings", {"model": endpoint.name, "input": batch})
                entries = sorted(response["data"], key=lambda item: item["index"])
                if [item["index"] for item in entries] != list(range(len(batch))):
                    raise ValueError("embedding result indices do not match input")
                batches.append(np.asarray([item["embedding"] for item in entries], dtype=np.float32))
            vectors = np.concatenate(batches, axis=0)
        else:
            import torch

            with endpoint.lock:
                tokenizer, model = endpoint.load(rerank=False)
                batches = []
                for offset in range(0, len(texts), 16):
                    encoded = tokenizer(
                        texts[offset : offset + 16],
                        padding=True,
                        truncation=True,
                        max_length=512,
                        return_tensors="pt",
                    ).to(endpoint.runtime.device)
                    with torch.inference_mode():
                        output = model(**encoded).last_hidden_state[:, 0]
                        batches.append(np.asarray(output.float().cpu().tolist(), dtype=np.float32))
                vectors = np.concatenate(batches, axis=0)
        return vectors
    except APIError:
        raise
    except Exception as exc:
        logger.exception("Embedding inference failed")
        raise APIError(503, "向量模型不可用，请检查模型配置或服务连接后重试") from exc


class EmbeddingAdapter(ModelEndpoint):
    """OpenAI-compatible embeddings or the existing local embedding runtime."""

    def __init__(self, name: str, url: str, api_key: str, runtime: ModelRuntime):
        super().__init__(name, url, api_key, runtime)
        self.batch_size = int(os.getenv("WORKSPACE_EMBEDDING_BATCH_SIZE", "10"))
        if self.batch_size < 1:
            raise ValueError("WORKSPACE_EMBEDDING_BATCH_SIZE must be positive")
        default_prefix = "为这个句子生成表示以用于检索相关文章：" if name.startswith("BAAI/bge-") and "-zh-" in name else ""
        self.query_prefix = os.getenv("WORKSPACE_EMBEDDING_QUERY_PREFIX", default_prefix)

    def embed_documents(self, texts: list[str]) -> np.ndarray:
        return _encode(self, texts, self.batch_size)

    def embed_query(self, query: str) -> np.ndarray:
        return _encode(self, [self.query_prefix + query], self.batch_size)[0]
