"""Authenticated HTTP access to independently deployed model services."""

import os

import httpx
import numpy as np

from ..algorithms.providers.capacity import TransientModelError, config_number
from ..core.common import APIError


def embedding_identity() -> str:
    name = os.getenv("WORKSPACE_EMBEDDING_MODEL", "BAAI/bge-small-zh-v1.5")
    version = os.getenv("WORKSPACE_EMBEDDING_INDEX_VERSION", "").strip()
    return f"{name}@{version}" if version else name


class RemoteModelService:
    def __init__(self):
        self.embedding_url = os.environ["WORKSPACE_EMBEDDING_SERVICE_URL"].rstrip("/")
        self.rerank_url = os.getenv("WORKSPACE_RERANK_SERVICE_URL", "").rstrip("/")
        if not self.rerank_url:
            raise ValueError("WORKSPACE_RERANK_SERVICE_URL is required")
        token = os.environ.get("WORKSPACE_INTERNAL_TOKEN", "")
        if not token:
            raise ValueError("WORKSPACE_INTERNAL_TOKEN is required")
        self.client = httpx.Client(
            headers={"Authorization": f"Bearer {token}"},
            timeout=config_number("WORKSPACE_MODEL_RPC_TIMEOUT", 300, 0.1),
        )

    @property
    def embedding_model(self):
        return embedding_identity()

    @property
    def rerank_model(self):
        return os.getenv("WORKSPACE_RERANK_MODEL", "BAAI/bge-reranker-base")

    def close(self):
        self.client.close()

    def _call(self, base, action, payload=None):
        try:
            response = self.client.get(f"{base}/internal/v1/{action}") if payload is None else self.client.post(f"{base}/internal/v1/{action}", json=payload)
            data = response.json()
        except (httpx.TransportError, ValueError) as exc:
            raise TransientModelError("内部模型服务连接失败") from exc
        if response.status_code != 200 or data.get("code") != 0:
            message = data.get("message", "内部模型调用失败")
            if data.get("retryable") or response.status_code in (408, 429, 502, 504):
                raise TransientModelError(message, float(data.get("retry_after", 0)))
            raise APIError(response.status_code if response.status_code >= 400 else 503, message)
        return data["data"]

    def embed(self, texts):
        result = self._call(self.embedding_url, "embed", {"model": self.embedding_model, "texts": texts})
        return np.asarray(result["vectors"], dtype=np.float32)

    def embed_query(self, query):
        result = self._call(self.embedding_url, "embed-query", {"model": self.embedding_model, "query": query})
        return np.asarray(result["vector"], dtype=np.float32)

    def rerank(self, query, texts):
        result = self._call(self.rerank_url, "rerank", {"model": self.rerank_model, "query": query, "texts": texts})
        return np.asarray(result["scores"], dtype=np.float32)

    def info(self):
        embedding = self._call(self.embedding_url, "info")
        rerank = self._call(self.rerank_url, "info")
        return {
            "embedding_model": embedding["embedding_model"],
            "rerank_model": rerank["rerank_model"],
            "mode": "distributed",
            "embedding_mode": embedding["embedding_mode"],
            "rerank_mode": rerank["rerank_mode"],
            "embedding_loaded": embedding["embedding_loaded"],
            "rerank_loaded": rerank["rerank_loaded"],
        }
