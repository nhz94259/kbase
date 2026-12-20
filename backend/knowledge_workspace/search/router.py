"""External document retrieval scoped to one library API token."""

from fastapi import APIRouter, Request

from ..access.library_tokens import library_token_hash, require_library_token
from ..core.common import APIError, ok
from .repository import current_hits_visible, read_chunks
from .schemas import QueryRequest, QueryResponse
from .service import retrieve, validate_query

router = APIRouter(prefix="/api/v1")


@router.post(
    "/knowledge-workspace/teams/{team_id}/query",
    response_model=QueryResponse,
    response_model_exclude_none=True,
)
def query_documents(team_id: str, body: QueryRequest, request: Request):
    token_hash = library_token_hash(request)
    db = request.app.state.db
    query = validate_query(body.query)
    if len(body.dataset_ids) != 1:
        raise APIError(400, "每个知识库 Token 只能查询一个知识库")
    library_id = body.dataset_ids[0]
    with db.transaction() as conn:
        library = require_library_token(conn, token_hash, team_id, library_id)
        rows = read_chunks(conn, [library_id])
    results = retrieve(request.app.state.models, query, rows, body.top_k)
    # Check the credential again after inference, including revocation and expiry.
    with db.transaction() as conn:
        require_library_token(conn, token_hash, team_id, library_id)
        if not current_hits_visible(conn, [library_id], {result["id"] for result in results}):
            raise APIError(409, "查询期间文档发生变化，请重新查询")
    hits = [{**result, "chunk_id": result["id"], "rank": rank} for rank, result in enumerate(results, 1)]
    return ok({"query": query, "team_id": team_id, "libraries": [{"id": library["id"], "name": library["name"]}], "results": hits, "top_k": body.top_k})
