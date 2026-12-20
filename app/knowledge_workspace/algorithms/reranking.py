"""Cross-encoder relevance scores and final candidate ordering."""

from __future__ import annotations

import logging
from collections.abc import Sequence
import numpy as np

from ..core.common import APIError
from .providers.runtime import ModelEndpoint

logger = logging.getLogger(__name__)


def _score(endpoint: ModelEndpoint, query: str, texts: list[str]) -> np.ndarray:
    if not texts:
        return np.empty((0,), dtype=np.float32)
    try:
        if endpoint.url:
            response = endpoint.post(
                "rerank",
                {
                    "model": endpoint.name,
                    "query": query,
                    "documents": texts,
                    "top_n": len(texts),
                },
            )
            entries = sorted(response["results"], key=lambda item: item["index"])
            if [item["index"] for item in entries] != list(range(len(texts))):
                raise ValueError("rerank result indices do not match input")
            scores = [item["relevance_score"] for item in entries]
        else:
            import torch

            scores = []
            with endpoint.lock:
                tokenizer, model = endpoint.load(rerank=True)
                for offset in range(0, len(texts), 8):
                    pairs = [[query, text] for text in texts[offset : offset + 8]]
                    encoded = tokenizer(
                        pairs,
                        padding=True,
                        truncation=True,
                        max_length=512,
                        return_tensors="pt",
                    ).to(endpoint.runtime.device)
                    with torch.inference_mode():
                        logits = model(**encoded).logits.reshape(-1)
                        scores.extend(logits.sigmoid().float().cpu().tolist())
        scores = np.asarray(scores, dtype=np.float32)
        if scores.shape != (len(texts),) or not np.isfinite(scores).all():
            raise ValueError("rerank returned incomplete or invalid scores")
        return scores
    except APIError:
        raise
    except Exception as exc:
        logger.exception("Rerank inference failed")
        raise APIError(503, "重排序模型不可用，请检查模型配置或服务连接后重试") from exc


class RerankingAdapter(ModelEndpoint):
    """HTTP relevance scorer or local cross-encoder with the same output contract."""

    def score(self, query: str, passages: list[str]) -> np.ndarray:
        return _score(self, query, passages)


def rerank_candidates(models, query: str, texts: Sequence[str], candidates: Sequence[int], limit: int) -> list[tuple[int, float]]:
    scores = models.rerank(query, [texts[index] for index in candidates])
    ranked = sorted(zip(candidates, scores), key=lambda item: -float(item[1]))[:limit]
    return [(index, float(score)) for index, score in ranked]
