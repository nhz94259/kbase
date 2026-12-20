import json
import os
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from knowledge_workspace.app import create_app
from knowledge_workspace.access.accounts import insert_account
from knowledge_workspace.access.schemas import AccountDetails
from knowledge_workspace.core.common import new_id, now
from knowledge_workspace.algorithms.retrieval import bm25, lexical_tokens
from knowledge_workspace.algorithms.pipeline import hybrid_candidates
from knowledge_workspace.algorithms.model_service import ModelService


def test_lexical_and_dense_candidates():
    tokens = lexical_tokens("设备X100安装")
    assert "设备" in tokens and "安装" in tokens and "x100" in tokens

    texts = ["设备 X100 的安装步骤", "售后服务维修说明", "X200 软件版本"]
    lexical_scores = bm25("设备 X100 安装", texts)
    assert lexical_scores[0] > 0
    assert lexical_scores[0] > lexical_scores[1]
    embeddings = np.asarray([[1, 0], [0, 1], [0.6, 0.8]], dtype=np.float32)
    query = np.asarray([1, 0], dtype=np.float32)
    candidates = hybrid_candidates(query, embeddings, lexical_scores)
    assert candidates[0] == 0
    assert set(candidates) == {0, 1, 2}


def _account(client: TestClient, identifier: str):
    password = "test-password-123"
    with client.app.state.db.transaction(write=True) as conn:
        account = insert_account(conn, AccountDetails(
            account=identifier, nickname=identifier, password=password
        ))
    login = client.post("/api/v1/auth/login", json={"account": identifier, "password": password})
    assert login.status_code == 200
    return (
        account.id,
        {"Authorization": login.headers["Authorization"]},
    )


def test_evaluation_scope_and_history(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app) as client:
        user_id, owner = _account(client, "owner@example.com")
        _, reader = _account(client, "reader@example.com")
        _, outsider = _account(client, "other@example.com")
        workspace = "/api/v1/knowledge-workspace/teams"
        team = client.post(workspace, headers=owner, json={"name": "产品团队"}).json()["data"]
        other_team = client.post(workspace, headers=owner, json={"name": "研发团队"}).json()["data"]
        team_id = team["id"]
        other_team_id = other_team["id"]
        team_path = f"{workspace}/{team_id}"
        library = client.post(
            f"{team_path}/libraries", headers=owner, json={"name": "产品手册"}
        ).json()["data"]
        other_library = client.post(
            f"{workspace}/{other_team_id}/libraries", headers=owner, json={"name": "研发资料"}
        ).json()["data"]
        library_id = library["id"]
        invitation = client.post(
            f"{team_path}/members",
            headers=owner,
            json={"account": "reader@example.com", "role": "reader"},
        )
        assert invitation.status_code == 200

        evaluations = f"{team_path}/evaluations"
        retrieval = f"{team_path}/query"
        query = {"dataset_ids": [library_id], "query": "怎么安装设备"}
        token_path = f"{team_path}/libraries/{library_id}/tokens"
        assert client.post(retrieval, headers=outsider, json=query).status_code == 401
        assert client.post(retrieval, headers=reader, json=query).status_code == 401
        assert client.post(token_path, headers=reader, json={"name": "forbidden"}).status_code == 403
        issued = client.post(token_path, headers=owner, json={"name": "客服", "expires_in_days": 90})
        assert issued.status_code == 200
        credential = issued.json()["data"]
        token_headers = {"Authorization": f"Bearer {credential['token']}"}
        assert client.post(retrieval, headers=token_headers, json={**query, "dataset_ids": [other_library["id"]]}).status_code == 403
        assert client.post(retrieval, headers=token_headers, json={**query, "dataset_ids": [library_id, other_library["id"]]}).status_code == 400
        assert client.post(f"{workspace}/{other_team_id}/query", headers=token_headers, json=query).status_code == 403
        assert client.post(retrieval, headers=token_headers, json={**query, "top_k": 51}).status_code == 422
        assert client.get(token_path, headers=token_headers).status_code == 401
        assert client.get(token_path, headers=reader).status_code == 403
        listed = client.get(token_path, headers=owner).json()["data"]
        assert len(listed) == 1 and listed[0]["id"] == credential["id"]
        assert "token" not in listed[0] and "token_hash" not in listed[0]
        assert client.get(f"/api/v1/datasets/{library_id}/documents", headers=token_headers).status_code == 401
        empty = client.post(retrieval, headers=token_headers, json=query)
        assert empty.status_code == 200
        assert empty.json()["data"]["results"] == []
        assert client.delete(f"{token_path}/{credential['id']}", headers=reader).status_code == 403
        assert client.delete(f"{token_path}/{credential['id']}", headers=owner).status_code == 200
        assert client.post(retrieval, headers=token_headers, json=query).status_code == 401
        expired = client.post(token_path, headers=owner, json={"name": "expired"}).json()["data"]
        with app.state.db.transaction(write=True) as conn:
            row = conn.execute("SELECT token_hash FROM library_tokens WHERE id=?", (expired["id"],)).fetchone()
            assert len(row["token_hash"]) == 64 and expired["token"] not in row["token_hash"]
            conn.execute("UPDATE library_tokens SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (expired["id"],))
        assert client.post(retrieval, headers={"Authorization": f"Bearer {expired['token']}"}, json=query).status_code == 401
        with app.state.db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM evaluations").fetchone()[0] == 0
        assert client.post(evaluations, headers=outsider, json=query).status_code == 403
        assert (
            client.post(
                evaluations,
                headers=owner,
                json={"dataset_ids": [library_id, other_library["id"]], "query": "安装说明"},
            ).status_code
            == 403
        )
        assert (
            client.post(
                evaluations, headers=reader, json={"dataset_ids": [], "query": "安装说明"}
            ).status_code
            == 400
        )
        # An empty, real index requires no model inference, and still has a
        # legitimate immutable run record that its creator may save.
        response = client.post(evaluations, headers=owner, json=query)
        assert response.status_code == 200
        record = response.json()["data"]
        assert record["results"] == []
        assert not record["saved"]
        assert client.get(evaluations, headers=owner).json()["data"] == []
        record_url = f"{evaluations}/{record['id']}"
        assert client.patch(record_url, headers=reader).status_code == 404
        assert client.patch(record_url, headers=owner).json()["data"]["saved"]
        assert client.get(evaluations, headers=owner).json()["data"][0]["id"] == record["id"]
        assert client.get(evaluations, headers=reader).json()["data"] == []

        # A persisted historic snapshot must become inaccessible when its
        # source document is deleted, even if the caller still owns the team.
        document_id = new_id()
        historical_id = new_id()
        database = app.state.db
        with database.transaction(write=True) as conn:
            conn.execute(
                """
                INSERT INTO documents
                    (id,library_id,name,size,source_path,sha256,created_at,updated_at)
                VALUES (?, ?, '说明.pdf', 0, '', '', ?, ?)
                """,
                (document_id, library_id, now(), now()),
            )
            conn.execute(
                """
                INSERT INTO evaluations
                    (id,user_id,team_id,query,dataset_ids,libraries,results,saved,created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                """,
                (
                    historical_id,
                    user_id,
                    team_id,
                    "接线",
                    json.dumps([library_id]),
                    json.dumps([library]),
                    json.dumps(
                        [{"document_id": document_id, "library_id": library_id, "snippet": "资料"}]
                    ),
                    now(),
                ),
            )
        assert any(
            item["id"] == historical_id for item in client.get(evaluations, headers=owner).json()["data"]
        )
        with database.transaction(write=True) as conn:
            conn.execute("DELETE FROM documents WHERE id=?", (document_id,))
        assert all(
            item["id"] != historical_id for item in client.get(evaluations, headers=owner).json()["data"]
        )
        assert client.patch(f"{evaluations}/{historical_id}", headers=owner).status_code == 404
        with database.transaction(write=True) as conn:
            conn.execute("DELETE FROM members WHERE team_id=? AND user_id=?", (team_id, user_id))
        assert client.get(evaluations, headers=owner).status_code == 403


@pytest.mark.skipif(
    os.environ.get("WORKSPACE_RUN_MODEL_TESTS") != "1",
    reason="Optional real-model integration check requires local model cache.",
)
def test_cached_embedding_and_reranking(tmp_path):
    model_service = ModelService()
    texts = ["设备安装：先连接电源，按下启动键。", "苹果树喜欢阳光和通风环境。"]
    vectors = model_service.embed(texts)
    assert vectors.shape[0] == 2
    assert np.allclose(np.linalg.norm(vectors, axis=1), 1.0, atol=1e-6)
    query = "设备怎么启动？"
    ranked = model_service.rerank(query, texts)
    assert ranked.shape == (2,)
    assert ranked[0] > ranked[1]

    # Exercise the same upload, background ingestion, and evaluation endpoints
    # that the confirmed workspace pages call, with the actual models.
    app = create_app(tmp_path, model_service=model_service)
    with TestClient(app) as client:
        _, owner = _account(client, "models@example.com")
        workspace = "/api/v1/knowledge-workspace/teams"
        team = client.post(workspace, headers=owner, json={"name": "设备资料"}).json()["data"]
        team_id = team["id"]
        team_url = f"{workspace}/{team_id}"
        headers = {**owner, "X-Knowledge-Workspace-Team": team_id}
        library = client.post(
            f"{team_url}/libraries", headers=owner, json={"name": "安装手册"}
        ).json()["data"]
        unselected_library = client.post(
            f"{team_url}/libraries", headers=owner, json={"name": "未选文档库"}
        ).json()["data"]

        indexed_ids = []
        for library_id, docs in (
            (library["id"], [("安装说明.txt", texts[0]), ("植物资料.txt", texts[1])]),
            (unselected_library["id"], [("未选文档.txt", query)]),
        ):
            docs_url = f"/api/v1/datasets/{library_id}/documents"
            doc_ids = []
            for name, content in docs:
                upload = client.post(
                    docs_url,
                    headers=headers,
                    files={"file": (name, content.encode(), "text/plain")},
                    data={"parent_path": "产品/说明书"},
                )
                assert upload.status_code == 200
                doc_ids.append(upload.json()["data"][0]["id"])
            if library_id == library["id"]:
                indexed_ids = doc_ids
            assert client.post(
                f"{docs_url}/parse", headers=headers, json={"document_ids": doc_ids}
            ).status_code == 200
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                documents = client.get(docs_url, headers=headers).json()["data"]["docs"]
                assert all(doc["ingestion_status"] != "FAILED" for doc in documents), documents
                if all(doc["ingestion_status"] == "COMPLETED" for doc in documents):
                    break
                time.sleep(0.1)
            else:
                pytest.fail(f"Ingestion did not finish: {documents}")

        eval_url = f"{team_url}/evaluations"
        run = client.post(
            eval_url, headers=owner, json={"dataset_ids": [library["id"]], "query": query}
        )
        assert run.status_code == 200, run.text
        record = run.json()["data"]
        results = record["results"]
        assert len(results) == 2
        assert [item["document_id"] for item in results] == indexed_ids
        with app.state.db.transaction() as conn:
            evaluation_count = conn.execute("SELECT COUNT(*) FROM evaluations").fetchone()[0]
        issued = client.post(f"{team_url}/libraries/{library['id']}/tokens", headers=owner, json={"name": "real model test"})
        assert issued.status_code == 200
        token_headers = {"Authorization": f"Bearer {issued.json()['data']['token']}"}
        generic = client.post(f"{team_url}/query", headers=token_headers,
                              json={"query": query, "dataset_ids": [library["id"]], "top_k": 1})
        assert generic.status_code == 200, generic.text
        hit = generic.json()["data"]["results"][0]
        assert hit["rank"] == 1 and hit["chunk_id"] == results[0]["id"]
        assert hit["document_id"] == indexed_ids[0]
        assert hit["library_id"] == library["id"]
        assert hit["snippet"] and hit["score"] == pytest.approx(results[0]["score"])
        assert len(generic.json()["data"]["results"]) == 1
        with app.state.db.transaction() as conn:
            assert conn.execute("SELECT COUNT(*) FROM evaluations").fetchone()[0] == evaluation_count
        assert all(item["library_id"] == library["id"] for item in results)
        assert results[0]["document_name"] == "安装说明.txt"
        assert results[0]["snippet"] == texts[0]
        assert results[0]["score"] > results[1]["score"]
        assert client.patch(f"{eval_url}/{record['id']}", headers=owner).status_code == 200
        assert client.get(eval_url, headers=owner).json()["data"][0]["results"] == results
