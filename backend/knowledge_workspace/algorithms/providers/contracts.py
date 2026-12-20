"""Stable input and output contracts for independently replaceable model providers."""

from __future__ import annotations

from typing import Protocol
import numpy as np


class EmbeddingProvider(Protocol):
    @property
    def name(self) -> str: ...

    @property
    def mode(self) -> str: ...

    @property
    def loaded(self) -> bool: ...

    def embed_documents(self, texts: list[str]) -> np.ndarray:
        """Return one finite vector per input text, in input order and one dimension."""
        ...

    def embed_query(self, query: str) -> np.ndarray:
        """Return one vector in the same vector space used for document embeddings."""
        ...


class RerankingProvider(Protocol):
    @property
    def name(self) -> str: ...

    @property
    def mode(self) -> str: ...

    @property
    def loaded(self) -> bool: ...

    def score(self, query: str, passages: list[str]) -> np.ndarray:
        """Return one finite relevance score for each passage, in input order; larger is better."""
        ...
