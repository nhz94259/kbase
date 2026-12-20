"""Independent model inference HTTP services with distributed admission."""

from contextlib import asynccontextmanager
import hmac
import os

from fastapi import Depends, FastAPI, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..algorithms.model_service import ModelService
from ..algorithms.providers.capacity import TransientModelError, config_number
from ..algorithms.providers.runtime import ModelEndpoint
from ..core.common import APIError, ok
from ..core.config import DEFAULT_DATA_DIR
from ..core.database import open_database
from .model_capacity import DistributedGate, DistributedPacer


class TextBatch(BaseModel):
    model: str
    texts: list[str] = Field(min_length=1, max_length=1000)


class Query(BaseModel):
    model: str
    query: str


class Rerank(TextBatch):
    query: str


def create_model_app(role: str, *, data_dir=None, database_url=None, model_service=None):
    if role not in ("embedding", "rerank"):
        raise ValueError("Model role must be embedding or rerank")

    @asynccontextmanager
    async def lifespan(app):
        token = os.environ.get("WORKSPACE_INTERNAL_TOKEN", "")
        if not token:
            raise ValueError("WORKSPACE_INTERNAL_TOKEN is required")
        url = database_url or os.environ["WORKSPACE_DATABASE_URL"]
        db = open_database(data_dir or os.getenv("WORKSPACE_DATA_DIR", DEFAULT_DATA_DIR), url)
        model = model_service or ModelService()
        kind = role.upper()
        gate = DistributedGate(
            db,
            role,
            int(os.getenv(f"WORKSPACE_{kind}_MAX_CONCURRENCY", "1")),
            config_number(f"WORKSPACE_{kind}_WAIT_TIMEOUT", 120, 0.01),
            config_number("WORKSPACE_MODEL_PERMIT_LEASE_SECONDS", 30, 0.3),
        )
        provider = model.embedding if role == "embedding" else model.reranker
        if isinstance(provider, ModelEndpoint) and provider.url:
            provider.pacers[kind] = DistributedPacer(db, role, config_number(f"WORKSPACE_{kind}_REQUESTS_PER_SECOND", 0, 0))
        app.state.models, app.state.gate, app.state.token = model, gate, token
        yield

    app = FastAPI(title=f"KBase {role} model", lifespan=lifespan)

    def authorize(request: Request, authorization: str = Header(default="")):
        expected = f"Bearer {request.app.state.token}"
        if not hmac.compare_digest(authorization, expected):
            raise APIError(401, "内部模型服务凭据无效")

    @app.exception_handler(APIError)
    async def error(_: Request, exc: APIError):
        return JSONResponse(
            status_code=exc.status, content={"code": exc.status, "message": exc.message, "retryable": isinstance(exc, TransientModelError), "retry_after": getattr(exc, "retry_after", 0)}
        )

    @app.get("/health")
    def health():
        return ok({"service": f"{role}-model", "status": "ready"})

    @app.get("/internal/v1/info", dependencies=[Depends(authorize)])
    def info(request: Request):
        return ok(request.app.state.models.info())

    if role == "embedding":

        @app.post("/internal/v1/embed", dependencies=[Depends(authorize)])
        def embed(body: TextBatch, request: Request):
            models = request.app.state.models
            if body.model != models.embedding_model:
                raise APIError(409, "向量模型身份不匹配")
            with request.app.state.gate.acquire(interactive=False):
                result = models.embed(body.texts)
            return ok({"vectors": result.tolist()})

        @app.post("/internal/v1/embed-query", dependencies=[Depends(authorize)])
        def embed_query(body: Query, request: Request):
            models = request.app.state.models
            if body.model != models.embedding_model:
                raise APIError(409, "向量模型身份不匹配")
            with request.app.state.gate.acquire(interactive=True):
                result = models.embed_query(body.query)
            return ok({"vector": result.tolist()})
    else:

        @app.post("/internal/v1/rerank", dependencies=[Depends(authorize)])
        def rerank(body: Rerank, request: Request):
            models = request.app.state.models
            if body.model != models.rerank_model:
                raise APIError(409, "重排模型身份不匹配")
            with request.app.state.gate.acquire(interactive=True):
                result = models.rerank(body.query, body.texts)
            return ok({"scores": result.tolist()})

    return app


def create_from_env():
    return create_model_app(os.environ["WORKSPACE_MODEL_ROLE"])
