"""Exercise the actual external request adapters and stable provider interface."""

import httpx
import numpy as np
import pytest

from knowledge_workspace.algorithms.model_service import ModelService
from knowledge_workspace.core.common import APIError


def test_independent_external_provider_configuration(monkeypatch):
    monkeypatch.setenv("WORKSPACE_EMBEDDING_URL", "https://embedding.example/v1")
    monkeypatch.setenv("WORKSPACE_RERANK_URL", "https://rerank.example/v1/rerank")
    monkeypatch.setenv("WORKSPACE_EMBEDDING_MODEL", "text-embedding-v4")
    monkeypatch.setenv("WORKSPACE_RERANK_MODEL", "BAAI/bge-reranker-v2-m3")
    monkeypatch.setenv("WORKSPACE_EMBEDDING_API_KEY", "embedding-test-key")
    monkeypatch.setenv("WORKSPACE_RERANK_API_KEY", "rerank-test-key")
    monkeypatch.setenv("WORKSPACE_EMBEDDING_BATCH_SIZE", "10")
    monkeypatch.setenv("WORKSPACE_EMBEDDING_QUERY_PREFIX", "search: ")
    calls = []

    def post(url, headers, json, timeout):
        calls.append((url, headers, json))
        if url == "https://embedding.example/v1/embeddings":
            assert headers["Authorization"] == "Bearer embedding-test-key"
            assert json["model"] == "text-embedding-v4"
            response = {"data": [{"index": i, "embedding": [float(len(text)), 1.0]} for i, text in reversed(list(enumerate(json["input"])))]}
        else:
            assert url == "https://rerank.example/v1/rerank"
            assert headers["Authorization"] == "Bearer rerank-test-key"
            assert json["model"] == "BAAI/bge-reranker-v2-m3"
            assert json["query"] == "how to return"
            assert json["top_n"] == len(json["documents"])
            response = {
                "results": [
                    {"index": 1, "relevance_score": 0.9},
                    {"index": 0, "relevance_score": 0.2},
                ]
            }
        return httpx.Response(200, json=response, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", post)
    models = ModelService()
    texts = ["文" * (i + 1) for i in range(24)]
    vectors = models.embed(texts)
    assert vectors.shape == (24, 2)
    assert np.allclose(np.linalg.norm(vectors, axis=1), 1)
    assert vectors[0, 0] < vectors[-1, 0]
    assert [len(call[2]["input"]) for call in calls] == [10, 10, 4]
    assert models.embed_query("退货").shape == (2,)
    assert calls[-1][2]["input"] == ["search: 退货"]
    assert np.allclose(models.rerank("how to return", ["a", "b"]), [0.2, 0.9])
    assert models.info()["embedding_mode"] == models.info()["rerank_mode"] == "remote"


def test_custom_provider_contract_validates_output():
    class CustomEmbedding:
        name = "custom-embedding"
        mode = "remote"
        loaded = True

        def embed_documents(self, texts):
            return np.array([[3, 4] for _ in texts], dtype=np.float32)

        def embed_query(self, query):
            return np.array([3, 4], dtype=np.float32)

    class CustomReranking:
        name = "custom-reranker"
        mode = "remote"
        loaded = True

        def score(self, query, passages):
            return np.array([0.3] * len(passages), dtype=np.float32)

    models = ModelService(CustomEmbedding(), CustomReranking())
    assert np.allclose(models.embed(["hello"]), [[0.6, 0.8]])
    assert np.allclose(models.embed_query("query"), [0.6, 0.8])
    assert np.allclose(models.rerank("query", ["document"]), [0.3])
    assert models.embedding_model == "custom-embedding"
    assert models.rerank_model == "custom-reranker"

    class InvalidReranking(CustomReranking):
        def score(self, query, passages):
            return np.array([np.nan])

    with pytest.raises(APIError):
        ModelService(CustomEmbedding(), InvalidReranking()).rerank("query", ["document"])
