"""Shared local/HTTP inference runtime for the algorithm modules."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from threading import Lock

import httpx

from ...core.config import PROJECT_ROOT
from .capacity import RequestPacer, TransientModelError, config_number


def _default_cache() -> Path:
    previous_cache = PROJECT_ROOT / ".cache/knowledge-workspace-live/hf"
    return previous_cache if previous_cache.is_dir() else Path.home() / ".cache/huggingface"


class ModelRuntime:
    def __init__(self) -> None:
        cache_root = Path(os.getenv("WORKSPACE_MODEL_CACHE", os.getenv("HF_HOME", str(_default_cache())))).expanduser()
        self.cache_dir = cache_root / "hub" if (cache_root / "hub").is_dir() else cache_root
        self.local_only = os.getenv("WORKSPACE_MODEL_LOCAL_ONLY", "false").lower() in {
            "true",
            "1",
            "yes",
        }
        self.device = os.getenv("WORKSPACE_MODEL_DEVICE", "cpu")

    def load(self, model_name: str, *, rerank: bool):
        import torch
        from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer

        # Preserve independently configurable inference thread usage.
        torch.set_num_threads(int(os.getenv("WORKSPACE_MODEL_THREADS", "2")))
        path = Path(model_name).expanduser()
        source = str(path) if path.is_dir() else model_name
        options = {
            "cache_dir": str(self.cache_dir),
            "local_files_only": self.local_only,
            "trust_remote_code": False,
        }
        tokenizer = AutoTokenizer.from_pretrained(source, **options)
        model_type = AutoModelForSequenceClassification if rerank else AutoModel
        model = model_type.from_pretrained(source, **options).eval().to(self.device)
        return tokenizer, model


class ModelEndpoint:
    """One independently configured inference model and its lazy local state."""

    def __init__(self, name: str, url: str, api_key: str, runtime: ModelRuntime):
        self.name = name
        self.url = url.rstrip("/")
        self.api_key = api_key
        self.runtime = runtime
        self.lock = Lock()
        self.local_model = None
        self.pacers = {}

    @property
    def mode(self) -> str:
        return "remote" if self.url else "local"

    @property
    def loaded(self) -> bool:
        return self.local_model is not None

    def load(self, *, rerank: bool):
        if self.local_model is None:
            self.local_model = self.runtime.load(self.name, rerank=rerank)
        return self.local_model

    def post(self, endpoint: str, payload: dict) -> dict:
        url = self.url if self.url.endswith(f"/{endpoint}") else f"{self.url}/{endpoint}"
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        kind = "EMBEDDING" if endpoint == "embeddings" else "RERANK"
        with self.lock:
            if kind not in self.pacers:
                self.pacers[kind] = RequestPacer(config_number(f"WORKSPACE_{kind}_REQUESTS_PER_SECOND", 0, 0))
            pacer = self.pacers[kind]
        pacer.wait(config_number(f"WORKSPACE_{kind}_WAIT_TIMEOUT", 120, 0.01))
        try:
            response = httpx.post(url, json=payload, headers=headers, timeout=120)
            response.raise_for_status()
        except httpx.TransportError as exc:
            raise TransientModelError("模型连接暂时不可用") from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status in (408, 429) or 500 <= status < 600:
                try:
                    retry_after = float(exc.response.headers.get("Retry-After", "0"))
                    if not 0 <= retry_after < float("inf"):
                        retry_after = 0
                except ValueError:
                    try:
                        retry_after = max(0.0, (parsedate_to_datetime(exc.response.headers["Retry-After"]) - datetime.now(timezone.utc)).total_seconds())
                    except (ValueError, TypeError, KeyError):
                        retry_after = 0
                raise TransientModelError(f"模型暂时不可用 (HTTP {status})", retry_after) from exc
            raise
        return response.json()
