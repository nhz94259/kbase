"""Combine hybrid recall, rank fusion and cross-encoder reranking."""

from __future__ import annotations
from collections.abc import Sequence
import numpy as np

from .ranking import reciprocal_rank_fusion
from .retrieval import bm25, dense_candidates, lexical_candidates
from .reranking import rerank_candidates

CANDIDATE_LIMIT = 50
FINAL_RESULT_LIMIT = 5


def hybrid_candidates(query_vector: np.ndarray, embeddings: np.ndarray, lexical_scores: np.ndarray) -> list[int]:
    dense = dense_candidates(query_vector, embeddings, CANDIDATE_LIMIT)
    sparse = lexical_candidates(lexical_scores, CANDIDATE_LIMIT)
    return reciprocal_rank_fusion((dense, sparse), CANDIDATE_LIMIT)


def rank_passages(models, query: str, query_vector: np.ndarray, embeddings: np.ndarray, texts: Sequence[str], top_k: int = FINAL_RESULT_LIMIT) -> list[tuple[int, float]]:
    candidates = hybrid_candidates(query_vector, embeddings, bm25(query, texts))
    return rerank_candidates(models, query, texts, candidates, top_k)
