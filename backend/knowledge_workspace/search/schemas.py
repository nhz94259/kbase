"""Public retrieval request and ranked document-chunk response contracts."""

from typing import Any
from pydantic import BaseModel, Field

from ..algorithms.pipeline import CANDIDATE_LIMIT, FINAL_RESULT_LIMIT


class QueryRequest(BaseModel):
    dataset_ids: list[str]
    query: str
    top_k: int = Field(default=FINAL_RESULT_LIMIT, ge=1, le=CANDIDATE_LIMIT)


class LibraryReference(BaseModel):
    id: str
    name: str


class QueryHit(BaseModel):
    rank: int
    chunk_id: str
    document_id: str
    document_name: str
    library_id: str
    library_name: str
    snippet: str
    score: float
    page: int | None = None
    positions: list[list[float]] | None = None
    image_refs: list[dict[str, Any]] | None = None
    image_id: str | None = None
    image: str | None = None


class QueryResult(BaseModel):
    query: str
    team_id: str
    libraries: list[LibraryReference]
    results: list[QueryHit]
    top_k: int


class QueryResponse(BaseModel):
    code: int
    message: str
    data: QueryResult
