"""Real PostgreSQL model replica admission and inference RPC tests."""

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import threading
import time
from uuid import uuid4

import numpy as np
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
import pytest
from fastapi.testclient import TestClient

from knowledge_workspace.algorithms.model_service import ModelService
from knowledge_workspace.core.database import Database
from knowledge_workspace.core.migrate import migrate
from knowledge_workspace.core.postgres import PostgresDatabase
from knowledge_workspace.services.model_api import create_model_app
from knowledge_workspace.services.model_capacity import DistributedGate, DistributedPacer, server_time


def _until(predicate, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    pytest.fail("Condition not reached")


def _data(response):
    assert response.status_code == 200, response.text
    assert response.json()["code"] == 0
    return response.json()["data"]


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

def upgrade_workspace(db, workspace_version):
    if workspace_version >= 13:
        migrations = Path(__file__).resolve().parents[1] / "kbase/core"
        with db.transaction(write=True) as conn:
            for version in range(13, workspace_version + 1):
                conn.execute((migrations / f"schema_v{version}.sql").read_text())
            conn.execute("UPDATE workspace_schema_version SET version=%s", (workspace_version,))


@pytest.mark.parametrize("workspace_version", [12, 13, 14, 15])
def test_internal_model_role_credentials_and_identity(cluster, workspace_version):
    root, url, db = cluster
    upgrade_workspace(db, workspace_version)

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


@pytest.mark.parametrize("workspace_version", [12, 15])
def test_sqlite_to_postgres_preserves_bytes_and_ids(cluster, tmp_path, workspace_version):
    """Preserve the historical import regression without starting a Python business API."""
    _, _, target = cluster
    upgrade_workspace(target, workspace_version)
    local = Database(tmp_path / "sqlite-source")
    vector = np.array([1, 0, 0], dtype=np.float32).tobytes()
    stamp = "2026-01-01T00:00:00Z"
    with local.transaction(write=True) as conn:
        conn.execute("INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES(?,?,?,?,?)", ("u", "fixture", "Fixture", "unused", stamp))
        conn.execute("INSERT INTO teams(id,name,owner_id,created_at) VALUES(?,?,?,?)", ("t", "Team", "u", stamp))
        conn.execute("INSERT INTO libraries(id,team_id,name,created_at,updated_at) VALUES(?,?,?,?,?)", ("l", "t", "Library", stamp, stamp))
        conn.execute("INSERT INTO documents(id,library_id,name,size,source_path,sha256,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)", ("d", "l", "migrate.txt", 12, "migrate.txt", "fixture", stamp, stamp))
        conn.execute("INSERT INTO chunks(id,document_id,ordinal,content,embedding,embedding_dim,embedding_model) VALUES(?,?,?,?,?,?,?)", ("c", "d", 0, "source bytes", vector, 3, "test-model"))
    counts = migrate(local.path, target)
    assert counts["documents"] == 1 and counts["chunks"] == 1
    with local.transaction() as source, target.transaction() as dest:
        original = source.execute("SELECT id,content,embedding FROM chunks").fetchone()
        if workspace_version == 15:
            copied = dest.execute("SELECT id,content,embedding::real[] FROM chunks").fetchone()
            assert tuple(copied)[:2] == tuple(original)[:2]
            assert np.array(copied[2], dtype=np.float32).tobytes() == original[2]
        else:
            copied = dest.execute("SELECT id,content,embedding FROM chunks").fetchone()
            assert tuple(copied) == tuple(original)
    with pytest.raises(ValueError, match="empty"):
        migrate(local.path, target)
