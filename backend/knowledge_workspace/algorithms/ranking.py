"""Rank fusion for heterogeneous retrieval signals."""

from collections.abc import Sequence


def reciprocal_rank_fusion(rankings: Sequence[Sequence[int]], limit: int) -> list[int]:
    """Combine rankings without mixing dense and lexical score scales."""
    fused: dict[int, float] = {}
    for ranking in rankings:
        for rank, index in enumerate(ranking, start=1):
            fused[index] = fused.get(index, 0.0) + 1 / (60 + rank)
    return sorted(fused, key=lambda index: (-fused[index], index))[:limit]
