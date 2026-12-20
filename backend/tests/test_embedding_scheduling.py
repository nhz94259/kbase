"""Acceptance cases for the real durable scheduler, provider admission and version publication."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from knowledge_workspace.algorithms.model_service import ModelService
from knowledge_workspace.algorithms.providers.capacity import InferenceGate, RequestPacer, TransientModelError
from knowledge_workspace.app import create_app
from knowledge_workspace.core.common import APIError
from knowledge_workspace.ingestion.queue import DocumentQueue
from knowledge_workspace.ingestion import worker
from test_ingestion import API, WORKSPACE, TestEmbeddingService, _create_account, _data, _post_file, _wait_for_document, _workspace


class SearchableModel(TestEmbeddingService):
    def embed_query(self, query):
        return np.array([1, 0, 0], dtype=np.float32)

    def rerank(self, query, texts):
        return np.array([1 if query in text else 0.1 for text in texts], dtype=np.float32)


def _until(predicate, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    pytest.fail("Condition not reached")


def _library_token(client, team, library, headers):
    path = f"{WORKSPACE}/teams/{team['id']}/libraries/{library['id']}/tokens"
    data = _data(client.post(path, headers=headers, json={"name": "acceptance"}))
    return {"Authorization": "Bearer " + data["token"]}


def _query(client, team, library, token, query="旧版"):
    return client.post(f"{WORKSPACE}/teams/{team['id']}/query", headers=token, json={"dataset_ids": [library["id"]], "query": query, "top_k": 5})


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


def test_multi_worker_queue_and_lease_heartbeat(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_INDEX_WORKERS", "2")
    monkeypatch.setenv("WORKSPACE_INDEX_LEASE_SECONDS", "0.6")
    lock = threading.Lock()
    release = threading.Event()
    active = 0
    peak = 0

    class Blocked(SearchableModel):
        def embed(self, texts):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
            try:
                assert release.wait(5)
                return super().embed(texts)
            finally:
                with lock:
                    active -= 1

    with TestClient(create_app(tmp_path, Blocked())) as client:
        _, headers, _, library = _workspace(client, "multi")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        ids = [_data(_post_file(client, endpoint, headers, f"file{i}.txt", f"文档{i}".encode()))[0]["id"] for i in range(5)]
        try:
            _until(lambda: active == 2)
            time.sleep(0.9)
            stats = _data(client.get(f"{API}/datasets/{library['id']}/indexing", headers=headers))
            assert stats["running"] == 2 and stats["queued"] == 3
            with client.app.state.db.transaction() as conn:
                expiry = conn.execute("SELECT MIN(lease_until) FROM documents WHERE ingestion_status='RUNNING'").fetchone()[0]
            assert expiry > time.time()
            assert peak == 2
        finally:
            release.set()
        for doc_id in ids:
            _wait_for_document(client, endpoint, headers, doc_id, "COMPLETED")
        assert peak <= 2


def test_expired_claim_is_fenced_and_recovered(tmp_path, monkeypatch):
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        client.app.state.worker.stop()
        _, headers, _, library = _workspace(client, "lease")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "lease.txt", "租约测试".encode()))[0]
        queue = DocumentQueue(client.app.state.db)
        a = queue.claim("test-model")
        assert a["id"] == doc["id"] and queue.claim("test-model") is None
        with client.app.state.db.transaction(write=True) as conn:
            conn.execute("UPDATE documents SET lease_until=? WHERE id=?", (time.time() - 1, doc["id"]))
        b = queue.claim("test-model")
        assert a["lease_token"] != b["lease_token"]
        assert not queue.progress(a, 1, "过期任务")
        assert not queue.heartbeat(a)
        client.app.state.worker.process_document(a)
        with client.app.state.db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] == 0
        client.app.state.worker.process_document(b)
        client.app.state.worker.process_document(queue.claim("test-model", "embed"))
        assert _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")["published_revision"] == 0


def test_transient_retry_reuses_successful_batch(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_INDEX_RETRY_BASE_SECONDS", "0.1")
    monkeypatch.setattr(worker, "EMBED_BATCH_SIZE", 1)
    calls = []

    class Flaky(SearchableModel):
        def embed(self, texts):
            calls.append(texts[0])
            if len(calls) == 2:
                raise TransientModelError("HTTP 429")
            return super().embed(texts)

    with TestClient(create_app(tmp_path, Flaky())) as client:
        _, headers, _, library = _workspace(client, "resume")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        content = "甲" * 420 + "乙" * 420 + "丙" * 420
        doc = _data(_post_file(client, endpoint, headers, "long.txt", content.encode()))[0]
        completed = _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        assert completed["chunk_count"] >= 3
        assert calls.count(calls[0]) == 1
        assert calls[1] == calls[2]
        with client.app.state.db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM embedding_checkpoints").fetchone()[0] == 0


@pytest.mark.parametrize("transient,expected_calls", [(True, 3), (False, 1)])
def test_terminal_failure_then_manual_retry(tmp_path, monkeypatch, transient, expected_calls):
    monkeypatch.setenv("WORKSPACE_INDEX_MAX_RETRIES", "2")
    monkeypatch.setenv("WORKSPACE_INDEX_RETRY_BASE_SECONDS", "0.03")
    calls = []

    class Failure(SearchableModel):
        broken = True

        def embed(self, texts):
            calls.append(texts)
            if self.broken:
                if transient:
                    raise TransientModelError("模型限流")
                raise APIError(503, "配置错误")
            return super().embed(texts)

    model = Failure()
    with TestClient(create_app(tmp_path, model)) as client:
        _, headers, _, library = _workspace(client, "retry")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "fail.txt", b"retry me"))[0]
        result = _wait_for_document(client, endpoint, headers, doc["id"], "FAILED")
        assert len(calls) == expected_calls and "失败" in result["progress_msg"]
        model.broken = False
        _data(client.post(endpoint + "/parse", headers=headers, json={"document_ids": [doc["id"]]}))
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")


def test_published_index_stays_visible_until_new_revision_and_empty_removes_it(tmp_path):
    blocked = threading.Event()
    release = threading.Event()

    class Updating(SearchableModel):
        def embed(self, texts):
            if "新版" in texts[0]:
                blocked.set()
                assert release.wait(5)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, Updating())) as client:
        _, headers, team, library = _workspace(client, "revision")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        created = _data(client.post(endpoint + "/markdown", headers=headers, json={"title": "修订"}))
        doc_id = created["id"]
        edit = endpoint + f"/{doc_id}/markdown"
        _data(client.put(edit, headers=headers, json={"title": "修订", "content": "旧版", "revision": 1}))
        _wait_for_document(client, endpoint, headers, doc_id, "COMPLETED")
        token = _library_token(client, team, library, headers)
        hit = _data(_query(client, team, library, token))["results"][0]
        assert hit["snippet"] == "旧版"
        revised = _data(client.put(edit, headers=headers, json={"title": "新标题", "content": "新版", "revision": 2}))
        assert revised["published_revision"] == 2
        try:
            assert blocked.wait(5)
            assert _data(_query(client, team, library, token))["results"][0]["snippet"] == "旧版"
        finally:
            release.set()
        result = _wait_for_document(client, endpoint, headers, doc_id, "COMPLETED")
        assert result["published_revision"] == 3
        hit = _data(_query(client, team, library, token))["results"][0]
        assert hit["snippet"] == "新版" and hit["document_name"] == "新标题.md"
        same = _data(client.put(edit, headers=headers, json={"title": "新标题", "content": "新版", "revision": 3}))
        assert same["revision"] == 3
        _data(client.put(edit, headers=headers, json={"title": "新标题", "content": " ", "revision": 3}))
        assert _data(_query(client, team, library, token))["results"] == []


def test_file_replacement_automatic_reindex_and_permissions(tmp_path):
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        _, headers, team, library = _workspace(client, "replace")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "same.txt", b"old"))[0]
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        duplicate = _data(_post_file(client, endpoint, headers, "same.txt", b"old"))[0]
        assert duplicate["id"] == doc["id"] and duplicate["revision"] == 0
        assert _post_file(client, endpoint, headers, "same.txt", b"new").status_code == 409
        new = _data(client.post(endpoint, headers=headers, files={"file": ("same.txt", b"new")}, data={"parent_path": "资料/第一批", "replace_existing": "true"}))[0]
        assert new["id"] == doc["id"] and new["revision"] == 1
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        assert client.get(endpoint + "/" + doc["id"], headers=headers).content == b"new"
        reader, reader_headers = _create_account(client, "reader-scheduling")
        reader_headers["X-Knowledge-Workspace-Team"] = team["id"]
        _data(client.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=headers, json={"account": reader["account"], "role": "reader"}))
        assert client.get(f"{API}/datasets/{library['id']}/indexing", headers=reader_headers).status_code == 200
        assert client.post(endpoint + "/reindex", headers=reader_headers).status_code == 403
        assert _data(client.post(endpoint + "/reindex", headers=headers))["scheduled_count"] == 1
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        token = _library_token(client, team, library, headers)
        assert client.get(f"{API}/datasets/{library['id']}/indexing", headers=token).status_code == 401


def test_changed_model_auto_rebuilds_without_mixed_spaces(tmp_path):
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        _, headers, team, library = _workspace(client, "model-change")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "old-model.txt", b"source"))[0]
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        token = _library_token(client, team, library, headers)
    started = threading.Event()
    release = threading.Event()

    class NewModel(SearchableModel):
        embedding_model = "new-model"

        def embed(self, texts):
            started.set()
            assert release.wait(5)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, NewModel())) as client:
        try:
            assert started.wait(5)
            assert _query(client, team, library, token).status_code == 409
        finally:
            release.set()
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        assert _query(client, team, library, token).status_code == 200
        with client.app.state.db.transaction() as conn:
            assert conn.execute("SELECT DISTINCT embedding_model FROM chunks").fetchone()[0] == "new-model"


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


def test_index_change_while_query_running_rejects_old_snapshot(tmp_path):
    started = threading.Event()
    release = threading.Event()

    class SlowQuery(SearchableModel):
        def rerank(self, query, texts):
            started.set()
            assert release.wait(5)
            return super().rerank(query, texts)

    with TestClient(create_app(tmp_path, SlowQuery())) as client:
        _, headers, team, library = _workspace(client, "query-snapshot")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        created = _data(client.post(endpoint + "/markdown", headers=headers, json={"title": "内容"}))
        doc_id = created["id"]
        edit = endpoint + f"/{doc_id}/markdown"
        _data(client.put(edit, headers=headers, json={"title": "内容", "content": "旧版", "revision": 1}))
        _wait_for_document(client, endpoint, headers, doc_id, "COMPLETED")
        token = _library_token(client, team, library, headers)
        with ThreadPoolExecutor(max_workers=1) as executor:
            pending = executor.submit(_query, client, team, library, token)
            try:
                assert started.wait(5)
                _data(client.put(edit, headers=headers, json={"title": "内容", "content": "", "revision": 2}))
            finally:
                release.set()
            assert pending.result(timeout=5).status_code == 409
        assert _data(_query(client, team, library, token))["results"] == []


def test_large_batch_is_persisted_and_duplicate_requests_do_not_duplicate_index(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_INDEX_WORKERS", "3")
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        client.app.state.worker.stop()
        _, headers, _, library = _workspace(client, "large-batch")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        ids = [_data(_post_file(client, endpoint, headers, f"batch-{i}.txt", f"文档 {i}".encode()))[0]["id"] for i in range(55)]
        assert len(set(ids)) == 55
        assert _data(client.get(f"{API}/datasets/{library['id']}/indexing", headers=headers))["queued"] == 55
        assert _data(client.post(endpoint + "/parse", headers=headers, json={"document_ids": ids}))["success_count"] == 55
        client.app.state.worker.start()
        _until(lambda: _data(client.get(f"{API}/datasets/{library['id']}/indexing", headers=headers))["indexed"] == 55, timeout=15)
        _data(client.post(endpoint + "/parse", headers=headers, json={"document_ids": ids}))
        with client.app.state.db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0] == 55
            assert conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] == 55
            assert conn.execute("SELECT COUNT(*) FROM documents WHERE ingestion_status='COMPLETED'").fetchone()[0] == 55


def test_expired_worker_checkpoint_survives_service_restart(tmp_path, monkeypatch):
    from knowledge_workspace.ingestion.chunking import make_chunks
    from knowledge_workspace.ingestion.parsers import ImageStore, extract_blocks

    monkeypatch.setattr(worker, "EMBED_BATCH_SIZE", 1)
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        client.app.state.worker.stop()
        _, headers, _, library = _workspace(client, "checkpoint-restart")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "long.txt", ("甲" * 420 + "乙" * 420 + "丙" * 420).encode()))[0]
        db = client.app.state.db
        queue = DocumentQueue(db)
        claimed = queue.claim("test-model")
        chunks = make_chunks(extract_blocks(db.files / claimed["source_path"], claimed["name"], ImageStore(db.images, doc["id"])))
        vector = SearchableModel().embed([chunks[0].content])[0]
        vector = vector / np.linalg.norm(vector)
        assert queue.checkpoint(claimed, "test-model", chunks, {0: vector})
        with db.transaction(write=True) as conn:
            conn.execute("UPDATE documents SET lease_until=? WHERE id=?", (time.time() - 1, doc["id"]))
    calls = []

    class Resume(SearchableModel):
        def embed(self, texts):
            calls.extend(texts)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, Resume())) as client:
        completed = _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        assert completed["chunk_count"] == len(chunks)
        assert chunks[0].content not in calls
        assert len(calls) == len(chunks) - 1


def test_delayed_retry_does_not_block_next_document(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKSPACE_INDEX_RETRY_BASE_SECONDS", "0.05")
    attempts = 0

    class Delay(SearchableModel):
        def embed(self, texts):
            nonlocal attempts
            if texts[0] == "slow":
                attempts += 1
                if attempts == 1:
                    raise TransientModelError("限流", retry_after=1.0)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, Delay())) as client:
        _, headers, _, library = _workspace(client, "delayed")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        slow = _data(_post_file(client, endpoint, headers, "slow.txt", b"slow"))[0]
        fast = _data(_post_file(client, endpoint, headers, "fast.txt", b"fast"))[0]
        _wait_for_document(client, endpoint, headers, fast["id"], "COMPLETED")
        waiting = _data(client.get(endpoint, headers=headers, params={"id": slow["id"]}))["docs"][0]
        assert waiting["ingestion_status"] == "SCHEDULED" and waiting["retry_count"] == 1
        assert _data(client.get(f"{API}/datasets/{library['id']}/indexing", headers=headers))["retrying"] == 1
        _wait_for_document(client, endpoint, headers, slow["id"], "COMPLETED")
        assert attempts == 2


def test_failed_new_revision_preserves_old_index_and_invalid_vector_is_permanent(tmp_path):
    class InvalidUpdate(SearchableModel):
        def embed(self, texts):
            if "新版" in texts[0]:
                return np.array([[np.nan, 0, 0]], dtype=np.float32)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, InvalidUpdate())) as client:
        _, headers, team, library = _workspace(client, "failed-update")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(client.post(endpoint + "/markdown", headers=headers, json={"title": "文档"}))
        edit = endpoint + f"/{doc['id']}/markdown"
        _data(client.put(edit, headers=headers, json={"title": "文档", "content": "旧版", "revision": 1}))
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        token = _library_token(client, team, library, headers)
        _data(client.put(edit, headers=headers, json={"title": "文档", "content": "新版", "revision": 2}))
        failed = _wait_for_document(client, endpoint, headers, doc["id"], "FAILED")
        assert failed["retry_count"] == 0 and failed["published_revision"] == 2
        assert _data(_query(client, team, library, token))["results"][0]["snippet"] == "旧版"


def test_model_change_requeues_failed_prior_target_but_same_target_restart_does_not(tmp_path):
    with TestClient(create_app(tmp_path, SearchableModel())) as client:
        _, headers, team, library = _workspace(client, "failed-model-change")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, headers, "source.txt", b"stable source"))[0]
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        token = _library_token(client, team, library, headers)

    class BrokenModel(SearchableModel):
        embedding_model = "broken-model"
        calls = 0

        def embed(self, texts):
            self.calls += 1
            raise APIError(503, "配置错误")

    broken = BrokenModel()
    with TestClient(create_app(tmp_path, broken)) as client:
        _wait_for_document(client, endpoint, headers, doc["id"], "FAILED")
        assert broken.calls == 1

    with TestClient(create_app(tmp_path, broken)) as client:
        time.sleep(0.35)
        assert broken.calls == 1
        assert _query(client, team, library, token).status_code == 409

    class FixedModel(SearchableModel):
        embedding_model = "fixed-model"

    with TestClient(create_app(tmp_path, FixedModel())) as client:
        _wait_for_document(client, endpoint, headers, doc["id"], "COMPLETED")
        assert _query(client, team, library, token).status_code == 200
