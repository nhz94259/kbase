"""Real PostgreSQL integration and process-level distributed acceptance."""

import base64
from concurrent.futures import ThreadPoolExecutor
import multiprocessing
import os
import threading
import time
from uuid import uuid4

import numpy as np
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
import pytest
from fastapi.testclient import TestClient
from pycrdt import Doc, Text

from knowledge_workspace.app import create_app
from knowledge_workspace.algorithms.model_service import ModelService
from knowledge_workspace.core.postgres import PostgresDatabase
from knowledge_workspace.core.migrate import migrate
from knowledge_workspace.ingestion.queue import DocumentQueue
from knowledge_workspace.ingestion.worker import JobWorker
from knowledge_workspace.services.model_api import create_model_app
from knowledge_workspace.services.model_capacity import DistributedGate, DistributedPacer, server_time
from test_ingestion import API, WORKSPACE, _workspace, _data, _create_account, _post_file, _wait_for_document
from test_embedding_scheduling import SearchableModel, _until, _library_token, _query


@pytest.fixture
def cluster(tmp_path, monkeypatch):
    dsn = os.getenv("WORKSPACE_TEST_DATABASE_URL")
    if not dsn:
        pytest.skip("WORKSPACE_TEST_DATABASE_URL required for real PostgreSQL integration")
    name = "kbase_test_" + uuid4().hex
    params = conninfo_to_dict(dsn)
    admin = make_conninfo(**{**params, "dbname": "postgres"})
    url = make_conninfo(**{**params, "dbname": name})
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    monkeypatch.setenv("WORKSPACE_EMBEDDING_MODEL", "test-model")
    monkeypatch.setenv("WORKSPACE_INTERNAL_TOKEN", "test-internal-token")
    monkeypatch.setenv("WORKSPACE_INDEX_LEASE_SECONDS", "1.5")
    monkeypatch.setenv("WORKSPACE_INDEX_WORKERS", "1")
    db = PostgresDatabase(tmp_path, url)
    try:
        yield tmp_path, url, db
    finally:
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))


def _stage_process(root, url, stage, stop):
    db = PostgresDatabase(root, url)
    worker = JobWorker(db, SearchableModel(), stage)
    worker.start()
    try:
        stop.wait(30)
    finally:
        worker.stop()


def _abandon_claim(root, url, claimed):
    db = PostgresDatabase(root, url)
    document = DocumentQueue(db).claim("test-model", "parse")
    assert document
    claimed.set()
    time.sleep(30)


def _start_workers(root, url, stage, count=1):
    context = multiprocessing.get_context("spawn")
    stop = context.Event()
    children = [context.Process(target=_stage_process, args=(str(root), url, stage, stop)) for _ in range(count)]
    for child in children:
        child.start()
    return stop, children


def _stop_workers(group):
    stop, children = group
    stop.set()
    for child in children:
        child.join(5)
        if child.is_alive():
            child.terminate()
            child.join(5)
        assert child.exitcode == 0


def _application(root, url, models=None):
    return create_app(root, models if models is not None else SearchableModel(), role="app", database_url=url)


def _pause_ingestion(client):
    for worker in client.app.state.workers:
        worker.stop()


def test_application_replicas_and_worker_processes_durable_handoff(cluster):
    root, url, db = cluster
    with TestClient(_application(root, url)) as a, TestClient(_application(root, url)) as b:
        _pause_ingestion(a)
        _pause_ingestion(b)
        _, owner, team, library = _workspace(a, "distributed-owner")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        docs = [_data(_post_file(a, endpoint, owner, f"dist-{i}.txt", f"source {i}".encode()))[0] for i in range(6)]
        assert len(_data(b.get(endpoint, headers=owner))["docs"]) == 6
        assert _data(b.get(f"{API}/datasets/{library['id']}/indexing", headers=owner))["queued"] == 6
        parsers = _start_workers(root, url, "parse", 2)
        try:

            def parsed():
                with db.transaction() as conn:
                    return conn.execute("SELECT COUNT(*) FROM parsed_documents").fetchone()[0] == 6

            _until(parsed, 15)
        finally:
            _stop_workers(parsers)
        with db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] == 0
            assert conn.execute("SELECT COUNT(*) FROM documents WHERE ingestion_stage='embed' AND ingestion_status='SCHEDULED'").fetchone()[0] == 6
        embeddings = _start_workers(root, url, "embed", 2)
        try:
            for doc in docs:
                _wait_for_document(b, endpoint, owner, doc["id"], "COMPLETED")
        finally:
            _stop_workers(embeddings)
        with db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] == 6
            assert conn.execute("SELECT COUNT(*) FROM parsed_documents").fetchone()[0] == 0
        token = _library_token(a, team, library, owner)
        left = _data(_query(a, team, library, token, "source"))
        right = _data(_query(b, team, library, token, "source"))
        assert left == right
        assert len(left["results"]) == 5
        assert b.get(endpoint, headers=token).status_code == 401
        assert a.get("/health").json()["data"]["role"] == "app"


def test_killed_parser_lease_recovers_from_other_process(cluster):
    root, url, db = cluster
    with TestClient(_application(root, url)) as api:
        _pause_ingestion(api)
        _, owner, _, library = _workspace(api, "abandoned")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(api, endpoint, owner, "crash.txt", b"durable"))[0]
        context = multiprocessing.get_context("spawn")
        claimed = context.Event()
        crashed = context.Process(target=_abandon_claim, args=(str(root), url, claimed))
        crashed.start()
        try:
            assert claimed.wait(10)
            with db.transaction() as conn:
                old = conn.execute("SELECT lease_token FROM documents WHERE id=?", (doc["id"],)).fetchone()[0]
                assert old
        finally:
            crashed.terminate()
            crashed.join(5)
        # A full application replica takes over the abandoned claim and embeds
        # its parsed artifact through its own two stage pools.
        with TestClient(_application(root, url)) as survivor:
            completed = _wait_for_document(survivor, endpoint, owner, doc["id"], "COMPLETED")
            assert completed["published_revision"] == 0
        with db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM chunks WHERE document_id=?", (doc["id"],)).fetchone()[0] == 1


def test_unified_replica_worker_counts_and_startup(cluster, monkeypatch):
    root, url, _ = cluster
    monkeypatch.setenv("WORKSPACE_PARSE_WORKERS", "2")
    monkeypatch.setenv("WORKSPACE_EMBED_WORKERS", "1")
    with TestClient(_application(root, url)) as app:
        assert [(w.stage, w.worker_count) for w in app.app.state.workers] == [("parse", 2), ("embed", 1)]
        assert all(thread.is_alive() for w in app.app.state.workers for thread in w._threads)
    assert all(not thread.is_alive() for w in app.app.state.workers for thread in w._threads)
    monkeypatch.delenv("WORKSPACE_DATABASE_URL", raising=False)
    with pytest.raises(ValueError, match="WORKSPACE_DATABASE_URL"):
        with TestClient(create_app(root, SearchableModel(), role="app")):
            pass
    monkeypatch.setenv("WORKSPACE_EMBED_WORKERS", "0")
    with pytest.raises(ValueError, match="WORKSPACE_EMBED_WORKERS"):
        with TestClient(_application(root, url)):
            pass


def test_active_replicas_deduplicate_uploads_and_survive_departure(cluster):
    root, url, db = cluster
    with TestClient(_application(root, url)) as survivor:
        with TestClient(_application(root, url)) as departing:
            _, owner, team, library = _workspace(departing, "replica-owner")
            _, foreign, other_team, other_library = _workspace(survivor, "other-team")
            endpoint = f"{API}/datasets/{library['id']}/documents"
            # A session created on one replica authorizes requests to the other.
            assert survivor.get(endpoint, headers=owner).status_code == 200
            assert departing.get(endpoint, headers=foreign).status_code == 403
            with ThreadPoolExecutor(max_workers=2) as executor:
                uploads = [
                    executor.submit(_post_file, client, endpoint, owner, "shared.txt", b"same document")
                    for client in (survivor, departing)
                ]
                documents = [_data(future.result())[0] for future in uploads]
            assert documents[0]["id"] == documents[1]["id"]

            doc_id = documents[0]["id"]
            _wait_for_document(survivor, endpoint, owner, doc_id, "COMPLETED")
            token = _library_token(departing, team, library, owner)
            assert _data(_query(survivor, team, library, token, "same")) == _data(_query(departing, team, library, token, "same"))
            assert _query(survivor, other_team, other_library, token, "same").status_code in (401, 403)
        assert all(not thread.is_alive() for w in departing.app.state.workers for thread in w._threads)

        # The remaining process still handles every business route and publishes
        # new work without a separate parser or worker deployment.
        followup = _data(_post_file(survivor, endpoint, owner, "next.txt", b"next document"))[0]
        _wait_for_document(survivor, endpoint, owner, followup["id"], "COMPLETED")
        result = _data(_query(survivor, team, library, token, "next"))
        assert result["results"][0]["document_id"] == followup["id"]
        with db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM chunks WHERE document_id=?", (doc_id,)).fetchone()[0] == 1
            assert conn.execute("SELECT COUNT(*) FROM chunks WHERE document_id=?", (followup["id"],)).fetchone()[0] == 1


def test_global_capacity_priority_expiry_and_pacing(cluster):
    root, url, db = cluster
    replica = PostgresDatabase(root, url)
    a, b = DistributedGate(db, "embedding", 1, 4, 0.6), DistributedGate(replica, "embedding", 1, 4, 0.6)
    order = []
    started = threading.Event()
    release = threading.Event()

    def call(gate, name, interactive, block=False):
        with gate.acquire(interactive=interactive):
            order.append(name)
            if block:
                started.set()
                assert release.wait(3)

    with ThreadPoolExecutor(max_workers=3) as executor:
        first = executor.submit(call, a, "first", False, True)
        assert started.wait(4)
        second = executor.submit(call, b, "background", False)
        third = executor.submit(call, b, "online", True)
        try:

            def waiting():
                with db.transaction() as conn:
                    return conn.execute("SELECT COUNT(*) FROM model_waiters").fetchone()[0] == 2

            _until(waiting)
            time.sleep(0.7)
            with db.transaction() as conn:
                assert conn.execute("SELECT COUNT(*) FROM model_permits").fetchone()[0] == 1
                assert conn.execute("SELECT expires_at FROM model_permits").fetchone()[0] > server_time(conn)
        finally:
            release.set()
        for future in (first, second, third):
            future.result(timeout=5)
    assert order == ["first", "online", "background"]
    with db.transaction(write=True) as conn:
        conn.execute("INSERT INTO model_permits(id,kind,expires_at) VALUES(?,?,?)", ("expired", "embedding", server_time(conn) - 1))
    with b.acquire(interactive=True):
        with db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM model_permits").fetchone()[0] == 1
    pacer1, pacer2 = DistributedPacer(db, "embedding", 20), DistributedPacer(replica, "embedding", 20)
    pacer1.wait(2)
    start = time.monotonic()
    pacer2.wait(2)
    assert time.monotonic() - start >= 0.025


def test_internal_model_role_credentials_and_identity(cluster):
    root, url, _ = cluster

    class Embedding:
        name = "test-model"
        mode = "remote"
        loaded = True

        def embed_documents(self, texts):
            return np.ones((len(texts), 3), dtype=np.float32)

        def embed_query(self, query):
            return np.ones(3, dtype=np.float32)

    models = ModelService(embedding_provider=Embedding())
    with TestClient(create_model_app("embedding", data_dir=root, database_url=url, model_service=models)) as model:
        payload = {"model": "test-model", "texts": ["a", "b"]}
        assert model.post("/internal/v1/embed", json=payload).status_code == 401
        headers = {"Authorization": "Bearer test-internal-token"}
        assert model.post("/internal/v1/embed", headers=headers, json={**payload, "model": "wrong"}).status_code == 409
        out = _data(model.post("/internal/v1/embed", headers=headers, json=payload))
        assert np.allclose(np.linalg.norm(out["vectors"], axis=1), 1)
        assert model.post("/internal/v1/rerank", headers=headers, json={**payload, "query": "a"}).status_code == 404


def test_collaboration_across_two_postgres_instances(cluster):
    root, url, db = cluster
    with (
        TestClient(_application(root, url)) as a,
        TestClient(_application(root, url)) as b,
    ):
        _, owner, team, library = _workspace(a, "collab-owner")
        editor, headers = _create_account(b, "collab-editor")
        _data(a.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=owner, json={"account": editor["account"], "role": "normal"}))
        doc = _data(a.post(f"{API}/datasets/{library['id']}/documents/markdown", headers=owner, json={"title": "shared"}))
        endpoint = f"{WORKSPACE}/teams/{team['id']}/libraries/{library['id']}/documents/{doc['id']}/collaboration"

        def receive(socket, kind):
            for _ in range(20):
                message = socket.receive_json()
                if message["type"] == kind:
                    return message
            pytest.fail("missing " + kind)

        def protocols(headers):
            return ["k-collaboration", "token." + headers["Authorization"].removeprefix("Bearer ")]

        with a.websocket_connect(endpoint, subprotocols=protocols(owner)) as first:
            state = receive(first, "state")
            receive(first, "presence")
            with b.websocket_connect(endpoint, subprotocols=protocols(headers)) as second:
                receive(second, "state")
                assert len(receive(second, "presence")["members"]) == 2
                assert len(receive(first, "presence")["members"]) == 2
                crdt = Doc()
                crdt.apply_update(base64.b64decode(state["update"]))
                vector = crdt.get_state()
                crdt.get("body", type=Text).insert(0, "跨实例更新")
                first.send_json({"type": "update", "id": "one", "update": base64.b64encode(crdt.get_update(vector)).decode()})
                receive(first, "ack")
                remote = receive(second, "update")
                assert remote["update"]
                first.send_json({"type": "publish", "id": "publish"})
                assert receive(first, "saved")["published"]["content"] == "跨实例更新"
                assert receive(second, "published")["published"]["content"] == "跨实例更新"

        def peers_left():
            with db.transaction() as conn:
                return conn.execute("SELECT COUNT(*) FROM collaboration_presence").fetchone()[0] == 0

        _until(peers_left)
        document_endpoint = f"{API}/datasets/{library['id']}/documents"
        indexed = _wait_for_document(b, document_endpoint, owner, doc["id"], "COMPLETED")
        assert indexed["published_revision"] == indexed["revision"]
        token = _library_token(b, team, library, owner)
        results = _data(_query(a, team, library, token, "跨实例更新"))["results"]
        assert any("跨实例更新" in result["snippet"] for result in results)


def test_sqlite_to_postgres_preserves_bytes_and_ids(cluster, tmp_path, monkeypatch):
    import sqlite3

    root, url, target = cluster
    local = tmp_path / "sqlite-source"
    with TestClient(create_app(local, SearchableModel(), database_url=None)) as client:
        _, owner, _, library = _workspace(client, "migration")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        doc = _data(_post_file(client, endpoint, owner, "migrate.txt", b"source bytes"))[0]
        _wait_for_document(client, endpoint, owner, doc["id"], "COMPLETED")
    counts = migrate(local / "workspace.sqlite3", target)
    assert counts["documents"] == 1 and counts["chunks"] == 1
    with sqlite3.connect(local / "workspace.sqlite3") as source, target.transaction() as dest:
        original = source.execute("SELECT id,content,embedding FROM chunks").fetchone()
        copied = dest.execute("SELECT id,content,embedding FROM chunks").fetchone()
        assert tuple(copied) == original
    with pytest.raises(ValueError, match="empty"):
        migrate(local / "workspace.sqlite3", target)
