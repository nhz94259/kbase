"""Dense vector and lexical BM25 recall."""

from __future__ import annotations
import math
import re
from collections import Counter
from collections.abc import Sequence
import numpy as np


_TOKEN_PATTERN = re.compile(r"[\u3400-\u9fff]+|[a-z0-9]+")


_CJK_PATTERN = re.compile(r"[\u3400-\u9fff]+")


def lexical_tokens(text: str) -> list[str]:
    """Tokenize Chinese without requiring an external segmentation dictionary.

    Single characters preserve recall, adjacent bigrams favor exact phrases,
    and Latin/digit runs preserve equipment identifiers and English words.
    """
    tokens: list[str] = []
    for word in _TOKEN_PATTERN.findall(text.casefold()):
        if _CJK_PATTERN.fullmatch(word):
            tokens.extend(word)
            tokens.extend(word[index : index + 2] for index in range(len(word) - 1))
        else:
            tokens.append(word)
    return tokens


def bm25(query: str, texts: Sequence[str]) -> np.ndarray:
    """Calculate BM25 over only the documents admitted by the selected scope."""
    count = len(texts)
    scores = np.zeros(count, dtype=np.float32)
    if not count:
        return scores
    term_frequencies = [Counter(lexical_tokens(text)) for text in texts]
    query_terms = Counter(lexical_tokens(query))
    lengths = [sum(freq.values()) for freq in term_frequencies]
    avg_length = sum(lengths) / count or 1.0
    k1, b = 1.5, 0.75
    for term, query_freq in query_terms.items():
        frequency = sum(term in counts for counts in term_frequencies)
        if not frequency:
            continue
        idf = math.log1p((count - frequency + 0.5) / (frequency + 0.5))
        for index, counts in enumerate(term_frequencies):
            tf = counts[term]
            if tf:
                saturation = tf + k1 * (1 - b + b * lengths[index] / avg_length)
                scores[index] += query_freq * idf * tf * (k1 + 1) / saturation
    return scores


def dense_candidates(query_vector: np.ndarray, embeddings: np.ndarray, limit: int) -> list[int]:
    scores = embeddings @ query_vector
    return [int(index) for index in np.argsort(-scores, kind="stable")[:limit]]


def lexical_candidates(lexical_scores: np.ndarray, limit: int) -> list[int]:
    return [int(index) for index in np.argsort(-lexical_scores, kind="stable") if lexical_scores[index] > 0][:limit]
