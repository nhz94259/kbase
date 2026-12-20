"""Configure the independent embedding and reranking models for KBase."""

from __future__ import annotations

import os
import numpy as np

from ..core.common import APIError
from .embedding import EmbeddingAdapter, normalize_embeddings
from .providers.contracts import EmbeddingProvider, RerankingProvider
from .providers.runtime import ModelRuntime
from .providers.capacity import InferenceGate, config_number
from .reranking import RerankingAdapter


class ModelService:
    def __init__(self, embedding_provider: EmbeddingProvider | None = None, reranking_provider: RerankingProvider | None = None) -> None:
        runtime = ModelRuntime()
        self.embedding = (
            embedding_provider
            if embedding_provider is not None
            else EmbeddingAdapter(
                os.getenv("WORKSPACE_EMBEDDING_MODEL", "BAAI/bge-small-zh-v1.5"),
                os.getenv("WORKSPACE_EMBEDDING_URL", ""),
                os.getenv("WORKSPACE_EMBEDDING_API_KEY", ""),
                runtime,
            )
        )
        self.reranker = (
            reranking_provider
            if reranking_provider is not None
            else RerankingAdapter(
                os.getenv("WORKSPACE_RERANK_MODEL", "BAAI/bge-reranker-base"),
                os.getenv("WORKSPACE_RERANK_URL", ""),
                os.getenv("WORKSPACE_RERANK_API_KEY", ""),
                runtime,
            )
        )

        self.embedding_gate = InferenceGate(
            int(os.getenv("WORKSPACE_EMBEDDING_MAX_CONCURRENCY", "1")),
            config_number("WORKSPACE_EMBEDDING_WAIT_TIMEOUT", 120, 0.01),
        )
        self.rerank_gate = InferenceGate(
            int(os.getenv("WORKSPACE_RERANK_MAX_CONCURRENCY", "1")),
            config_number("WORKSPACE_RERANK_WAIT_TIMEOUT", 120, 0.01),
        )
        self.index_version = os.getenv("WORKSPACE_EMBEDDING_INDEX_VERSION", "").strip()

    @property
    def embedding_model(self) -> str:
        return f"{self.embedding.name}@{self.index_version}" if self.index_version else self.embedding.name

    @property
    def rerank_model(self) -> str:
        return self.reranker.name

    def info(self) -> dict:
        embedding_mode = self.embedding.mode
        rerank_mode = self.reranker.mode
        return {
            "embedding_model": self.embedding_model,
            "rerank_model": self.rerank_model,
            "mode": embedding_mode if embedding_mode == rerank_mode else "mixed",
            "embedding_mode": embedding_mode,
            "rerank_mode": rerank_mode,
            "embedding_loaded": self.embedding.loaded,
            "rerank_loaded": self.reranker.loaded,
        }

    def embed(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.empty((0, 0), dtype=np.float32)
        with self.embedding_gate.acquire(interactive=False):
            return normalize_embeddings(self.embedding.embed_documents(texts), len(texts))

    def embed_query(self, query: str) -> np.ndarray:
        with self.embedding_gate.acquire(interactive=True):
            vector = np.asarray(self.embedding.embed_query(query), dtype=np.float32)
        if vector.ndim != 1:
            raise APIError(503, "查询向量格式无效")
        return normalize_embeddings(vector[None, :], 1)[0]

    def rerank(self, query: str, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.empty((0,), dtype=np.float32)
        with self.rerank_gate.acquire(interactive=True):
            scores = np.asarray(self.reranker.score(query, texts), dtype=np.float32)
        if scores.shape != (len(texts),) or not np.isfinite(scores).all():
            raise APIError(503, "重排序模型返回了不完整或无效的分数")
        return scores
