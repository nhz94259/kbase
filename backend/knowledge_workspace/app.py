"""Python product API entrypoint, independent of the RAGFlow Go runtime."""

from contextlib import asynccontextmanager
from pathlib import Path
import os

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .access.router import router as access_router
from .algorithms.model_service import ModelService
from .collaboration.router import router as collaboration_router
from .core.common import APIError, ok
from .core.config import DEFAULT_DATA_DIR, DEFAULT_UI_DIR
from .core.database import open_database
from .services.model_client import RemoteModelService
from .documents.router import router as documents_router
from .evaluation.router import router as evaluation_router
from .ingestion.worker import JobWorker
from .search.router import router as search_router


def create_app(data_dir: str | Path | None = None, model_service=None, *, role="local", database_url=None):
    if role not in ("local", "app"):
        raise ValueError("Invalid workspace service role")

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        directory = data_dir or os.environ.get("WORKSPACE_DATA_DIR", DEFAULT_DATA_DIR)
        url = database_url or os.getenv("WORKSPACE_DATABASE_URL")
        if role == "app" and not url:
            raise ValueError("Application replicas require WORKSPACE_DATABASE_URL")
        application.state.db = open_database(directory, url)
        models = model_service if model_service is not None else (
            ModelService() if role == "local" else RemoteModelService()
        )
        application.state.models = models
        workers = []
        application.state.workers = workers
        try:
            if role == "local":
                stages = ("all",)
            else:
                stages = ("parse", "embed")
            for stage in stages:
                worker = JobWorker(application.state.db, models, stage)
                workers.append(worker)
                worker.start()
            if role == "local":
                application.state.worker = workers[0]
            yield
        finally:
            for worker in workers:
                worker.request_stop()
            for worker in workers:
                worker.stop()
            if isinstance(models, RemoteModelService):
                models.close()

    application = FastAPI(title="K 知识平台", version="0.1.0", lifespan=lifespan)

    @application.exception_handler(APIError)
    async def api_exception(_: Request, exc: APIError):
        return JSONResponse(status_code=exc.status, content={"code": exc.status, "message": exc.message, "data": None})

    @application.exception_handler(RequestValidationError)
    async def validation_exception(_: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422,
            content={"code": 422, "message": "请求参数格式不正确，请检查输入。", "data": None},
        )

    @application.get("/health")
    @application.get("/api/v1/system/ping")
    def health():
        return ok({"service": "python-knowledge-workspace", "status": "ready", "role": role})

    @application.get("/api/v1/capabilities")
    def capabilities():
        return ok({"desktop": False, "product": "knowledge-workspace", "backend": "python"})

    @application.get("/api/v1/system/config")
    def config():
        return ok({"registerEnabled": False, "emailVerificationEnabled": False})

    @application.get("/api/v1/system/version")
    def version():
        return ok({"version": "0.1.0-python"})

    application.include_router(access_router)
    application.include_router(documents_router)
    application.include_router(evaluation_router)
    application.include_router(search_router)
    application.include_router(collaboration_router)

    ui_dir = Path(os.environ.get("WORKSPACE_UI_DIR", DEFAULT_UI_DIR)).resolve()
    index_path = ui_dir / "index.html"
    if index_path.is_file():
        @application.get("/", include_in_schema=False)
        @application.get("/login", include_in_schema=False)
        @application.get("/login-next", include_in_schema=False)
        @application.get("/knowledge-workspace", include_in_schema=False)
        def workspace_ui():
            return FileResponse(index_path)

        application.mount("/", StaticFiles(directory=ui_dir), name="workspace-assets")

    return application


app = create_app(role=os.getenv("WORKSPACE_SERVICE_ROLE", "local"))
