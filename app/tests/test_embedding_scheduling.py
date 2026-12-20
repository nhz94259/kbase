"""Model admission and remote inference error handling."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import numpy as np
import pytest

from knowledge_workspace.algorithms.model_service import ModelService
from knowledge_workspace.algorithms.providers.capacity import InferenceGate, RequestPacer, TransientModelError
from knowledge_workspace.core.common import APIError


def _until(predicate, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    pytest.fail("Condition not reached")

def test_query_priority_and_bounded_model_admission():
    gate = InferenceGate(1, 2)
    order = []
    started = threading.Event()
    release = threading.Event()

    def task(name, interactive, hold=False):
        with gate.acquire(interactive=interactive):
            order.append(name)
            if hold:
                started.set()
                assert release.wait(2)

    with ThreadPoolExecutor(max_workers=3) as pool:
        first = pool.submit(task, "first", False, True)
        assert started.wait(2)
        second = pool.submit(task, "background", False)
        third = pool.submit(task, "query", True)
        try:
            _until(lambda: gate.waiting_queries == 1)
        finally:
            release.set()
        for f in (first, second, third):
            f.result(timeout=3)
    assert order == ["first", "query", "background"]
    with InferenceGate(1, 0.02).acquire(interactive=False):
        pass
    timeout_gate = InferenceGate(1, 0.02)
    with timeout_gate.acquire(interactive=False):
        with pytest.raises(TransientModelError):
            with timeout_gate.acquire(interactive=True):
                pass
    assert timeout_gate.active == 0 and timeout_gate.waiting_queries == 0

def test_provider_rate_limit_and_recovery():
    pacer = RequestPacer(40)
    starts = []
    for _ in range(3):
        pacer.wait(1)
        starts.append(time.monotonic())
    assert min(b - a for a, b in zip(starts, starts[1:])) >= 0.022
    pacer = RequestPacer(1)
    pacer.wait(1)
    with pytest.raises(TransientModelError):
        pacer.wait(0.01)

@pytest.mark.parametrize("status, transient", [(429, True), (408, True), (503, True), (401, False), (400, False)])
def test_remote_http_error_classification(monkeypatch, status, transient):
    monkeypatch.setenv("WORKSPACE_EMBEDDING_URL", "https://model.example")

    def fail(url, **kwargs):
        return httpx.Response(status, headers={"Retry-After": "3"}, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fail)
    model = ModelService()
    with pytest.raises(APIError) as exc:
        model.embed(["test"])
    assert isinstance(exc.value, TransientModelError) == transient
    if transient:
        assert exc.value.retry_after == 3

def test_transport_error_is_retryable(monkeypatch):
    monkeypatch.setenv("WORKSPACE_EMBEDDING_URL", "https://model.example")

    def fail(*args, **kwargs):
        raise httpx.ReadTimeout("timeout")

    monkeypatch.setattr(httpx, "post", fail)
    with pytest.raises(TransientModelError):
        ModelService().embed(["test"])

def test_model_service_applies_shared_concurrency_to_provider(monkeypatch):
    monkeypatch.setenv("WORKSPACE_EMBEDDING_MAX_CONCURRENCY", "2")
    lock = threading.Lock()
    release = threading.Event()
    started = threading.Event()
    active = peak = 0

    class Provider:
        name = "capacity-test"
        mode = "remote"
        loaded = True

        def embed_documents(self, texts):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
                if active == 2:
                    started.set()
            try:
                assert release.wait(5)
                return np.ones((len(texts), 3), dtype=np.float32)
            finally:
                with lock:
                    active -= 1

        def embed_query(self, query):
            return self.embed_documents([query])[0]

    model = ModelService(embedding_provider=Provider())
    with ThreadPoolExecutor(max_workers=5) as executor:
        futures = [executor.submit(model.embed, ["doc"]) for _ in range(4)]
        futures.append(executor.submit(model.embed_query, "query"))
        try:
            assert started.wait(5)
            time.sleep(0.05)
            assert peak == 2
        finally:
            release.set()
        for future in futures:
            assert np.isfinite(future.result(timeout=5)).all()
    assert peak == 2
