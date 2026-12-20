"""Exercise Python uploads, document parsing, durable indexing and image access."""

import io
import time
from threading import Event

import numpy as np
import pytest
import pymupdf
from docx import Document
from fastapi.testclient import TestClient
from openpyxl import Workbook
from openpyxl.drawing.image import Image as SheetImage
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.util import Inches

from knowledge_workspace.app import create_app
from knowledge_workspace.access.accounts import insert_account
from knowledge_workspace.access.schemas import AccountDetails
from knowledge_workspace.core.database import Database
from knowledge_workspace.ingestion.parsers import ImageStore, extract_blocks
from knowledge_workspace.ingestion.chunking import make_chunks


API = "/api/v1"
WORKSPACE = f"{API}/knowledge-workspace"


class TestEmbeddingService:
    """A deterministic vector model for narrow worker behavior tests."""

    __test__ = False
    embedding_model = "test-model"

    def embed(self, texts):
        return np.array([[len(text) + 1, 2, 3] for text in texts], dtype=np.float32)


def _image_bytes():
    stream = io.BytesIO()
    Image.new("RGB", (24, 18), color=(123, 40, 190)).save(stream, format="PNG")
    return stream.getvalue()


def _make_pdf(path):
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((40, 50), "Valve maximum operating pressure is 35 MPa.")
        page.insert_image(pymupdf.Rect(50, 90, 74, 108), stream=_image_bytes())
        document.save(path)


def _data(response):
    assert response.status_code == 200, response.text
    assert response.json()["code"] == 0
    return response.json()["data"]


def _create_account(client, name):
    account = name
    password = "workspace-secret-123"
    with client.app.state.db.transaction(write=True) as conn:
        user = insert_account(conn, AccountDetails(account=account, nickname=name, password=password))
    profile = {"id": user.id, "account": user.account, "nickname": user.nickname}
    session = _data(client.post(f"{API}/auth/login", json={"account": account, "password": password}))
    return profile, {"Authorization": "Bearer " + session["access_token"]}


def _workspace(client, name):
    user, headers = _create_account(client, name)
    team = _data(client.post(f"{WORKSPACE}/teams", headers=headers, json={"name": "团队 " + name}))
    library = _data(client.post(
        f"{WORKSPACE}/teams/{team['id']}/libraries", headers=headers, json={"name": "设备手册"}
    ))
    return user, {**headers, "X-Knowledge-Workspace-Team": team["id"]}, team, library


def _post_file(client, endpoint, headers, filename, payload, parent="资料/第一批"):
    return client.post(endpoint, files={"file": (filename, payload)}, data={"parent_path": parent}, headers=headers)


def _wait_for_document(client, endpoint, headers, document_id, status):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        result = _data(client.get(endpoint, params={"id": document_id}, headers=headers))
        document = result["docs"][0]
        if document["ingestion_status"] == status:
            return document
        if document["ingestion_status"] == "FAILED" and status != "FAILED":
            pytest.fail(document["progress_msg"])
        time.sleep(0.05)
    pytest.fail(f"Document did not transition to {status}: {document}")


def test_upload_and_index_native_pdf_with_team_permissions(tmp_path):
    workspace_path = tmp_path / "data"
    pdf = tmp_path / "manual.pdf"
    _make_pdf(pdf)
    with TestClient(create_app(workspace_path, TestEmbeddingService())) as client:
        _, owner_headers, team, library = _workspace(client, "owner")
        _, other_headers, other_team, _ = _workspace(client, "other")
        reader, reader_headers = _create_account(client, "reader")
        reader_headers["X-Knowledge-Workspace-Team"] = team["id"]
        _data(client.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=owner_headers, json={
            "account": reader["account"], "role": "reader",
        }))
        endpoint = f"{API}/datasets/{library['id']}/documents"
        assert client.get(endpoint, headers=other_headers).status_code == 403
        assert client.get(endpoint, headers={**owner_headers, "X-Knowledge-Workspace-Team": other_team["id"]}).status_code == 403
        assert client.get(endpoint, headers={"Authorization": owner_headers["Authorization"]}).status_code == 403
        assert _post_file(client, endpoint, reader_headers, "manual.pdf", pdf.read_bytes()).status_code == 403
        assert _post_file(client, endpoint, owner_headers, "bad.exe", b"x").status_code == 400
        assert _post_file(client, endpoint, owner_headers, "bad.txt", b"").status_code == 400
        assert _post_file(client, endpoint, owner_headers, "bad.txt", b"x", "../outside").status_code == 400

        first = _data(_post_file(client, endpoint, owner_headers, "设备手册.pdf", pdf.read_bytes()))[0]
        document_id = first["id"]
        duplicate = _data(_post_file(client, endpoint, owner_headers, "设备手册.pdf", pdf.read_bytes()))[0]
        assert duplicate["id"] == document_id
        assert _post_file(client, endpoint, owner_headers, "设备手册.pdf", b"changed").status_code == 409
        assert first["parent_path"] == "资料/第一批"
        assert first["ingestion_status"] == "SCHEDULED"

        parse_endpoint = endpoint + "/parse"
        body = {"document_ids": [document_id]}
        assert client.post(parse_endpoint, headers=reader_headers, json=body).status_code == 403
        assert client.post(parse_endpoint, headers=owner_headers, json={"document_ids": [document_id, "unknown"]}).status_code == 403
        assert _data(client.post(parse_endpoint, headers=owner_headers, json=body))["success_count"] == 1
        completed = _wait_for_document(client, endpoint, owner_headers, document_id, "COMPLETED")
        assert completed["progress"] == 1
        assert completed["chunk_count"] >= 1
        assert completed["image_count"] == 1
        assert _data(client.get(endpoint, params=[("ids[]", document_id)], headers=reader_headers))["total"] == 1
        assert _data(client.get(endpoint, params={"keywords": "设备"}, headers=reader_headers))["total"] == 1
        filtered = _data(client.get(endpoint, params={"keywords": "不存在的文档"}, headers=reader_headers))
        assert filtered["total"] == 0
        assert filtered["summary"] == {"total": 1, "indexed": 1, "active": 0, "failed": 0, "images": 1}

        chunks = _data(client.get(endpoint + f"/{document_id}/chunks", headers=reader_headers))["chunks"]
        assert "35 MPa" in chunks[0]["content"]
        ref = chunks[0]["image_refs"][0]
        assert ref["page"] == 1 and ref["positions"][0][0] == 1
        image_path = f"{WORKSPACE}/images/{ref['image_id']}"
        image = client.get(image_path, headers=reader_headers)
        assert image.status_code == 200
        assert image.headers["content-type"] == "image/png"
        assert Image.open(io.BytesIO(image.content)).size == (24, 18)
        assert client.get(image_path, headers=other_headers).status_code == 403
        assert client.get(image_path).status_code == 401
        token_path = f"{WORKSPACE}/teams/{team['id']}/libraries/{library['id']}/tokens"
        token = _data(client.post(token_path, headers=owner_headers, json={"name": "Image client"}))
        token_headers = {"Authorization": f"Bearer {token['token']}"}
        assert client.get(image_path, headers=token_headers).content == image.content
        other_lib = _data(client.post(f"{WORKSPACE}/teams/{team['id']}/libraries", headers=owner_headers, json={"name":"Other library"}))
        other_token = _data(client.post(f"{WORKSPACE}/teams/{team['id']}/libraries/{other_lib['id']}/tokens", headers=owner_headers, json={"name":"Other token"}))
        assert client.get(image_path, headers={"Authorization": f"Bearer {other_token['token']}"}).status_code == 404
        assert client.delete(f"{token_path}/{token['id']}", headers=owner_headers).status_code == 200
        assert client.get(image_path, headers=token_headers).status_code == 401
        assert client.get(endpoint + f"/{document_id}", headers=reader_headers).content == pdf.read_bytes()

        with client.app.state.db.transaction() as conn:
            row = conn.execute("SELECT embedding,embedding_dim,embedding_model FROM chunks WHERE document_id=?", (document_id,)).fetchone()
            assert row["embedding_dim"] == 3
            assert row["embedding_model"] == "test-model"
            assert np.isclose(np.linalg.norm(np.frombuffer(row["embedding"], dtype="<f4")), 1)
        assert _data(client.post(parse_endpoint, headers=owner_headers, json=body))["success_count"] == 1

        corrupt = _data(_post_file(client, endpoint, owner_headers, "损坏.pdf", b"bad PDF"))[0]
        _data(client.post(parse_endpoint, headers=owner_headers, json={"document_ids": [corrupt["id"]]}))
        failed = _wait_for_document(client, endpoint, owner_headers, corrupt["id"], "FAILED")
        assert failed["chunk_count"] == 0 and "解析失败" in failed["progress_msg"]

    # The SQLite index, source files and image refs survive a fresh app instance.
    with TestClient(create_app(workspace_path, TestEmbeddingService())) as reopened:
        assert _data(reopened.get(endpoint, params={"id": document_id}, headers=owner_headers))["docs"][0]["ingestion_status"] == "COMPLETED"
        assert reopened.get(image_path, headers=reader_headers).status_code == 200

        reopened.app.state.models.embedding_model = "updated-model"
        _data(reopened.post(parse_endpoint, headers=owner_headers, json=body))
        _wait_for_document(reopened, endpoint, owner_headers, document_id, "COMPLETED")
        with reopened.app.state.db.transaction() as conn:
            model = conn.execute("SELECT embedding_model FROM chunks WHERE document_id=?", (document_id,)).fetchone()[0]
        assert model == "updated-model"
        assert reopened.get(image_path, headers=reader_headers).status_code == 404


def test_real_office_text_and_embedded_image_parsers(tmp_path):
    image = tmp_path / "embedded.png"
    image.write_bytes(_image_bytes())
    word_path = tmp_path / "manual.docx"
    word = Document()
    word.add_paragraph("设备维护周期三个月")
    word.add_picture(str(image))
    word.save(word_path)

    sheet_path = tmp_path / "inventory.xlsx"
    workbook = Workbook()
    workbook.active.title = "库存"
    workbook.active.append(["阀门", 35, "MPa"])
    workbook.active.add_image(SheetImage(image), "A1")
    workbook.save(sheet_path)
    workbook.close()

    slides_path = tmp_path / "instructions.pptx"
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "阀门安装说明"
    slide.shapes.add_picture(str(image), Inches(1), Inches(2))
    presentation.save(slides_path)

    for path, expected in (
        (word_path, "设备维护周期三个月"),
        (sheet_path, "阀门 | 35 | MPa"),
        (slides_path, "阀门安装说明"),
    ):
        images_root = tmp_path / (path.stem + "-images-" + path.suffix.lstrip("."))
        store = ImageStore(images_root, "document")
        chunks = make_chunks(extract_blocks(path, path.name, store))
        assert any(expected in chunk.content for chunk in chunks)
        assert len(store.records) == 1
        assert any(ref["image_id"] == store.records[0].id for chunk in chunks for ref in chunk.image_refs)
        assert (images_root / store.records[0].file_path).is_file()

    text_path = tmp_path / "maintenance.csv"
    text_path.write_bytes("名称,值\n检修周期,90天".encode("gb18030"))
    chunks = make_chunks(extract_blocks(text_path, text_path.name, ImageStore(tmp_path / "csv-images", "doc")))
    assert "检修周期 | 90天" in chunks[0].content


def test_worker_recovers_persisted_running_jobs(tmp_path):
    # A crash between queue claim and publication leaves RUNNING on disk.
    db_path = tmp_path / "workspace"
    with TestClient(create_app(db_path, TestEmbeddingService())) as client:
        _, headers, _, library = _workspace(client, "recover")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        record = _data(_post_file(client, endpoint, headers, "恢复.txt", "正式保养流程".encode()))[0]
        document_id = record["id"]

    with Database(db_path).transaction(write=True) as conn:
        conn.execute("UPDATE documents SET ingestion_status='RUNNING',progress=0.5 WHERE id=?", (document_id,))

    with TestClient(create_app(db_path, TestEmbeddingService())) as client:
        completed = _wait_for_document(client, endpoint, headers, document_id, "COMPLETED")
        assert completed["chunk_count"] == 1
        assert completed["progress"] == 1


def test_real_ocr_for_text_bearing_image(tmp_path):
    image = Image.new("RGB", (650, 170), "white")
    ImageDraw.Draw(image).text(
        (20, 45), "PUMP PRESSURE 35 MPa", fill="black", font=ImageFont.load_default(35)
    )
    path = tmp_path / "pressure.png"
    image.save(path)
    store = ImageStore(tmp_path / "images", "document")
    chunks = make_chunks(extract_blocks(path, path.name, store))
    recognized = "".join(chunks[0].content.split()).upper()
    assert "PUMP" in recognized and "35MPA" in recognized
    assert chunks[0].image_refs[0]["image_id"] == store.records[0].id
    assert (tmp_path / "images" / store.records[0].file_path).is_file()


def test_authored_documents_groups_and_index_revisions(tmp_path):
    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        _, owner, team, library = _workspace(client, "writer")
        reader, reader_headers = _create_account(client, "readonly")
        reader_headers["X-Knowledge-Workspace-Team"] = team["id"]
        _data(client.post(
            f"{WORKSPACE}/teams/{team['id']}/members",
            headers=owner, json={"account": reader["account"], "role": "reader"},
        ))
        endpoint = f"{API}/datasets/{library['id']}"
        docs = endpoint + "/documents"
        group = {"name": "操作手册", "parent_path": ""}
        assert client.post(endpoint + "/groups", headers=reader_headers, json=group).status_code == 403
        assert _data(client.post(endpoint + "/groups", headers=owner, json=group))["path"] == "操作手册"
        assert _data(client.post(endpoint + "/groups", headers=owner, json={
            "name": "维护", "parent_path": "操作手册",
        }))["path"] == "操作手册/维护"
        assert _data(client.get(docs, headers=reader_headers))["groups"] == ["操作手册", "操作手册/维护"]
        assert client.post(endpoint + "/groups", headers=owner, json=group).status_code == 409
        body = {"title": "新建指南", "parent_path": "操作手册/维护"}
        assert client.post(docs + "/markdown", headers=reader_headers, json=body).status_code == 403
        doc = _data(client.post(docs + "/markdown", headers=owner, json=body))
        document_id = doc["id"]
        assert doc["authored"] and doc["parent_path"] == "操作手册/维护"
        markdown_url = f"{docs}/{document_id}/markdown"
        draft = _data(client.get(markdown_url, headers=owner))
        assert draft == {"title": "新建指南", "content": "", "revision": 1}
        update = {"title": "维护指南", "content": "# 初次正文\n检查阀门压力。", "revision": 1}
        assert client.put(markdown_url, headers=reader_headers, json=update).status_code == 403
        assert _data(client.put(markdown_url, headers=owner, json=update))["revision"] == 2
        assert client.put(markdown_url, headers=owner, json=update).status_code == 409
        _wait_for_document(client, docs, owner, document_id, "COMPLETED")
        assert "初次正文" in _data(client.get(f"{docs}/{document_id}/chunks", headers=reader_headers))["chunks"][0]["content"]
        updated = {"title": "维护指南", "content": "# 最新正文\n更换过滤器。", "revision": 2}
        assert _data(client.put(markdown_url, headers=owner, json=updated))["revision"] == 3
        _wait_for_document(client, docs, owner, document_id, "COMPLETED")
        text = _data(client.get(f"{docs}/{document_id}/chunks", headers=reader_headers))["chunks"][0]["content"]
        assert "最新正文" in text and "初次正文" not in text
        assert _data(client.get(markdown_url, headers=reader_headers))["content"] == updated["content"]
        assert client.get(f"{docs}/{document_id}", headers=reader_headers).content.decode() == updated["content"]

        group_url = endpoint + "/groups"
        renamed = {"path": "操作手册", "name": "设备手册", "parent_path": ""}
        assert client.patch(group_url, headers=reader_headers, json=renamed).status_code == 403
        assert _data(client.patch(group_url, headers=owner, json=renamed))["path"] == "设备手册"
        assert client.patch(group_url, headers=owner, json={
            "path": "设备手册", "name": "设备手册", "parent_path": "设备手册/维护",
        }).status_code == 400
        listing = _data(client.get(docs, headers=owner))
        assert listing["groups"] == ["设备手册", "设备手册/维护"]
        assert listing["docs"][0]["parent_path"] == "设备手册/维护"
        location_url = f"{docs}/{document_id}/location"
        assert client.patch(location_url, headers=reader_headers, json={"parent_path": ""}).status_code == 403
        assert _data(client.patch(location_url, headers=owner, json={"parent_path": ""}))["parent_path"] == ""
        assert _data(client.get(markdown_url, headers=reader_headers))["content"] == updated["content"]
        assert "设备手册/维护" in _data(client.get(docs, headers=owner))["directory_paths"]


def test_bulk_documents_wait_for_busy_embedding_worker(tmp_path):
    started = Event()
    release = Event()

    class LimitedEmbeddingService(TestEmbeddingService):
        def embed(self, texts):
            if not started.is_set():
                started.set()
                assert release.wait(10)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, LimitedEmbeddingService())) as client:
        _, owner, _, library = _workspace(client, "batch-owner")
        endpoint = f"{API}/datasets/{library['id']}/documents"
        ids = [
            _data(_post_file(client, endpoint, owner, f"batch-{i}.txt", f"文档 {i}".encode()))[0]["id"]
            for i in range(5)
        ]
        _data(client.post(endpoint + "/parse", headers=owner, json={"document_ids": ids}))
        try:
            assert started.wait(5)
            listing = _data(client.get(endpoint, headers=owner))
            statuses = [doc["ingestion_status"] for doc in listing["docs"]]
            assert statuses.count("RUNNING") == 1
            assert statuses.count("SCHEDULED") == 4
            assert listing["summary"]["active"] == 5
            # Repeated scheduling does not start duplicate jobs.
            _data(client.post(endpoint + "/parse", headers=owner, json={"document_ids": ids}))
        finally:
            release.set()
        for document_id in ids:
            completed = _wait_for_document(client, endpoint, owner, document_id, "COMPLETED")
            assert completed["chunk_count"] == 1


def test_edit_while_previous_revision_is_indexing(tmp_path):
    embedding_started = Event()
    allow_embedding = Event()

    class BlockingEmbeddingService(TestEmbeddingService):
        def embed(self, texts):
            if any("旧版正文" in text for text in texts):
                embedding_started.set()
                assert allow_embedding.wait(5)
            return super().embed(texts)

    with TestClient(create_app(tmp_path, BlockingEmbeddingService())) as client:
        _, owner, _, library = _workspace(client, "writer")
        docs = f"{API}/datasets/{library['id']}/documents"
        document = _data(client.post(docs + "/markdown", headers=owner, json={"title": "维护指南"}))
        document_id = document["id"]
        endpoint = f"{docs}/{document_id}/markdown"
        _data(client.put(endpoint, headers=owner, json={
            "title": "维护指南", "content": "旧版正文", "revision": 1,
        }))
        try:
            assert embedding_started.wait(5)
            _data(client.put(endpoint, headers=owner, json={
                "title": "维护指南", "content": "最新正文", "revision": 2,
            }))
        finally:
            allow_embedding.set()
        _wait_for_document(client, docs, owner, document_id, "COMPLETED")
        chunks = _data(client.get(f"{docs}/{document_id}/chunks", headers=owner))["chunks"]
        assert [chunk["content"] for chunk in chunks] == ["最新正文"]
        assert len(list((tmp_path / "files").glob("*.md"))) == 1


def test_directory_order_and_library_roles(tmp_path):
    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        _, owner, team, library = _workspace(client, "owner")
        team_api = f"{WORKSPACE}/teams/{team['id']}"
        library_api = f"{team_api}/libraries/{library['id']}"
        library_members = library_api + "/members"
        docs = f"{API}/datasets/{library['id']}/documents"
        groups = f"{API}/datasets/{library['id']}/groups"
        move = f"{API}/datasets/{library['id']}/directory/move"
        other = _data(client.post(team_api + "/libraries", headers=owner, json={"name": "其他知识库"}))
        reader, reader_headers = _create_account(client, "reader")
        reader_headers["X-Knowledge-Workspace-Team"] = team["id"]
        _data(client.post(team_api + "/members", headers=owner, json={"account": reader["account"], "role": "reader"}))
        guest, guest_headers = _create_account(client, "guest")
        guest_headers["X-Knowledge-Workspace-Team"] = team["id"]

        # A member shared to only this library cannot see other team libraries or members.
        _data(client.post(library_members, headers=owner, json={"account": guest["account"], "role": "reader"}))
        assert _data(client.get(team_api + "/libraries", headers=guest_headers))[0]["id"] == library["id"]
        assert len(_data(client.get(team_api + "/libraries", headers=guest_headers))) == 1
        shared_team = _data(client.get(WORKSPACE + "/teams", headers=guest_headers))[0]
        assert shared_team["id"] == team["id"] and not shared_team["is_member"]
        assert client.get(team_api + "/members", headers=guest_headers).status_code == 403
        assert client.get(f"{API}/datasets/{other['id']}/documents", headers=guest_headers).status_code == 403
        assert client.get(docs, headers=guest_headers).status_code == 200
        assert client.post(groups, headers=guest_headers, json={"name": "无权创建"}).status_code == 403
        assert client.get(library_members, headers=guest_headers).status_code == 403
        assert client.post(team_api + "/evaluations", headers=guest_headers, json={"query": "测试", "dataset_ids": [other["id"]]}).status_code == 403
        record = _data(client.post(team_api + "/evaluations", headers=guest_headers, json={"query": "测试", "dataset_ids": [library["id"]]}))
        _data(client.patch(team_api + f"/evaluations/{record['id']}", headers=guest_headers))

        # A team reader can be granted edit/admin access to one library.
        _data(client.patch(library_members + "/" + reader["id"], headers=owner, json={"role": "normal"}))
        _data(client.post(groups, headers=reader_headers, json={"name": "甲"}))
        _data(client.post(groups, headers=reader_headers, json={"name": "乙"}))
        assert client.get(library_members, headers=reader_headers).status_code == 403
        document = _data(client.post(docs + "/markdown", headers=reader_headers, json={"title": "手册"}))
        doc_key = f"d:{document['id']}"
        # Reorder at the root, including group/document interleaving.
        order = ["g:乙", doc_key, "g:甲"]
        _data(client.patch(move, headers=reader_headers, json={"node_id": "g:乙", "parent_path": "", "ordered_ids": order}))
        assert _data(client.get(docs, headers=reader_headers))["directory_order"] == dict(zip(order, range(3)))
        # Move a document to a group; an inconsistent sibling payload rolls back.
        assert client.patch(move, headers=reader_headers, json={"node_id": doc_key, "parent_path": "甲", "ordered_ids": [doc_key, "g:不存在"]}).status_code == 409
        assert _data(client.get(docs, headers=reader_headers))["docs"][0]["parent_path"] == ""
        _data(client.patch(move, headers=reader_headers, json={"node_id": doc_key, "parent_path": "甲", "ordered_ids": [doc_key]}))
        assert _data(client.get(docs, headers=reader_headers))["docs"][0]["parent_path"] == "甲"
        _data(client.patch(move, headers=reader_headers, json={"node_id": "g:甲", "parent_path": "乙", "ordered_ids": ["g:乙/甲"]}))
        listing = _data(client.get(docs, headers=reader_headers))
        assert listing["docs"][0]["parent_path"] == "乙/甲"
        assert "g:乙/甲" in listing["directory_order"] and "g:甲" not in listing["directory_order"]
        assert client.patch(move, headers=guest_headers, json={"node_id": doc_key, "parent_path": "", "ordered_ids": [doc_key, "g:乙"]}).status_code == 403

        _data(client.patch(library_members + "/" + reader["id"], headers=owner, json={"role": "admin"}))
        assert client.get(library_members, headers=reader_headers).status_code == 200
        _data(client.patch(library_members + "/" + guest["id"], headers=reader_headers, json={"role": None}))
        assert client.get(docs, headers=guest_headers).status_code == 403
        assert client.get(team_api + "/evaluations", headers=guest_headers).status_code == 403
        _data(client.patch(library_members + "/" + reader["id"], headers=owner, json={"role": None}))
        assert client.post(groups, headers=reader_headers, json={"name": "被拒绝"}).status_code == 403
        assert client.get(docs, headers=reader_headers).status_code == 200


def test_collaboration_merges_persists_and_publishes(tmp_path):
    import base64
    from pycrdt import Doc, Text
    from starlette.websockets import WebSocketDisconnect

    def encoded(value):
        return base64.b64encode(value).decode()

    def collab_doc(message):
        doc = Doc()
        doc.apply_update(base64.b64decode(message["update"]))
        return doc

    def receive_type(socket, expected):
        for _ in range(10):
            message = socket.receive_json()
            if message["type"] == expected:
                return message
        pytest.fail(f"Expected collaboration event {expected}")

    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        _, owner, team, library = _workspace(client, "owner")
        editor, editor_headers = _create_account(client, "collaborator")
        reader, reader_headers = _create_account(client, "viewer")
        for user, headers, role in [(editor, editor_headers, "normal"), (reader, reader_headers, "reader")]:
            headers["X-Knowledge-Workspace-Team"] = team["id"]
            _data(client.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=owner,
                              json={"account": user["account"], "role": role}))
        docs = f"{API}/datasets/{library['id']}/documents"
        document = _data(client.post(docs + "/markdown", headers=owner, json={"title": "协同文档"}))
        endpoint = f"{WORKSPACE}/teams/{team['id']}/libraries/{library['id']}/documents/{document['id']}/collaboration"

        def connect(headers):
            return client.websocket_connect(endpoint, subprotocols=["k-collaboration", "token." + headers["Authorization"].removeprefix("Bearer ")])

        with pytest.raises(WebSocketDisconnect):
            with connect(reader_headers):
                pass

        with connect(owner) as first:
            a = collab_doc(receive_type(first, "state"))
            receive_type(first, "presence")
            with connect(editor_headers) as second:
                b = collab_doc(receive_type(second, "state"))
                assert len(receive_type(second, "presence")["members"]) == 2
                assert len(receive_type(first, "presence")["members"]) == 2
                selection = {"anchor": encoded(b"anchor"), "focus": encoded(b"focus")}
                second.send_json({"type": "selection", "selection": selection})
                for socket in (first, second):
                    cursor = receive_type(socket, "presence")["selections"][0]
                    assert cursor["userId"] == editor["id"]
                    assert cursor["name"] == editor["nickname"]
                    assert cursor["anchor"] == selection["anchor"]
                    assert cursor["focus"] == selection["focus"]
                second.send_json({"type": "selection", "selection": {"anchor": "invalid", "focus": "invalid"}})
                assert receive_type(second, "error")["status"] == 400
                sa, sb = a.get_state(), b.get_state()
                a.get("body", type=Text).insert(0, "Alice ")
                b.get("body", type=Text).insert(0, "Bob ")
                first.send_json({"type": "update", "id": "a", "update": encoded(a.get_update(sa))})
                second.send_json({"type": "update", "id": "b", "update": encoded(b.get_update(sb))})
                def receive_update_and_ack(socket):
                    received = {}
                    for _ in range(10):
                        event = socket.receive_json()
                        if event["type"] in ("ack","update"):
                            received[event["type"]] = event
                        if len(received) == 2:
                            return received["update"]
                    pytest.fail("缺少 ACK 或跨会话更新")

                remote_b = receive_update_and_ack(first)
                a.apply_update(base64.b64decode(remote_b["update"]))
                remote_a = receive_update_and_ack(second)
                b.apply_update(base64.b64decode(remote_a["update"]))
                merged = str(a.get("body", type=Text))
                assert "Alice" in merged and "Bob" in merged
                assert merged == str(b.get("body", type=Text))
                # Draft remains separate from the normal reader until publication.
                read_url = f"{docs}/{document['id']}/markdown"
                assert _data(client.get(read_url, headers=reader_headers))["content"] == ""
            assert receive_type(first, "presence")["selections"] == []

        with connect(owner) as reopened:
            persisted = collab_doc(receive_type(reopened, "state"))
            assert str(persisted.get("body", type=Text)) == merged
            receive_type(reopened, "presence")
            reopened.send_json({"type": "publish", "id": "save"})
            saved = receive_type(reopened, "saved")
            assert saved["published"]["content"] == merged
            assert saved["published"]["revision"] == 2
        _wait_for_document(client, docs, owner, document["id"], "COMPLETED")
        assert _data(client.get(read_url, headers=reader_headers))["content"] == merged
        assert client.get(f"{docs}/{document['id']}", headers=reader_headers).content.decode() == merged


def test_document_discussion_obeys_membership_and_persists(tmp_path):
    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        _, owner, team, library = _workspace(client, 'owner')
        editor, editor_headers = _create_account(client, 'editor')
        reader, reader_headers = _create_account(client, 'reader')
        _, outsider = _create_account(client, 'outsider')
        for user, headers, role in [(editor, editor_headers, 'normal'), (reader, reader_headers, 'reader')]:
            headers['X-Knowledge-Workspace-Team'] = team['id']
            _data(client.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=owner,
                              json={'account': user['account'], 'role': role}))
        outsider['X-Knowledge-Workspace-Team'] = team['id']
        documents = f"{API}/datasets/{library['id']}/documents"
        document = _data(client.post(documents + '/markdown', headers=owner, json={'title': '讨论验证'}))
        path = f"{documents}/{document['id']}"
        assert client.get(path + '/discussion', headers=outsider).status_code == 403
        assert client.post(path + '/comments', headers=reader_headers, json={'content': '禁止'}).status_code == 403
        assert client.put(path + '/like', headers=reader_headers, json={'liked': True}).status_code == 403
        comment = _data(client.post(path + '/comments', headers=editor_headers, json={'content': '共同讨论'}))
        for _ in range(2):
            _data(client.put(path + '/like', headers=editor_headers, json={'liked': True}))
        discussion = _data(client.get(path + '/discussion', headers=reader_headers))
        assert discussion['comment_count'] == 1 and discussion['like_count'] == 1
        assert discussion['comments'][0]['content'] == '共同讨论'
        assert not discussion['comments'][0]['can_delete']
        assert not discussion['liked']
        assert _data(client.get(path + '/discussion', headers=editor_headers))['liked']
        owner_comment = _data(client.post(path + '/comments', headers=owner, json={'content': '管理说明'}))
        assert client.delete(path + '/comments/' + owner_comment['id'], headers=editor_headers).status_code == 403
        assert client.delete(path + '/comments/' + comment['id'], headers=reader_headers).status_code == 403
        _data(client.delete(path + '/comments/' + comment['id'], headers=owner))
        _data(client.put(path + '/like', headers=editor_headers, json={'liked': False}))
    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        discussion = _data(client.get(path + '/discussion', headers=owner))
        assert discussion['comment_count'] == 1 and discussion['like_count'] == 0
        assert discussion['comments'][0]['id'] == owner_comment['id']


def test_imported_text_supports_collaborative_editing_and_keeps_file_type(tmp_path):
    import base64
    from pycrdt import Doc, Text
    from starlette.websockets import WebSocketDisconnect

    with TestClient(create_app(tmp_path, TestEmbeddingService())) as client:
        _, owner, team, library = _workspace(client, 'owner')
        reader, reader_headers = _create_account(client, 'reader')
        reader_headers['X-Knowledge-Workspace-Team'] = team['id']
        _data(client.post(f"{WORKSPACE}/teams/{team['id']}/members", headers=owner, json={'account': reader['account'], 'role': 'reader'}))
        docs = f"{API}/datasets/{library['id']}/documents"
        initial = '产品安装说明\n额定电压 24V。'
        document = _data(_post_file(client, docs, owner, '安装说明.txt', initial.encode('gb18030'), parent=''))[0]
        assert document['text_editable'] and not document['authored'] and document['revision'] == 0
        doc_path = docs + '/' + document['id']
        assert _data(client.get(doc_path + '/markdown', headers=owner))['content'] == initial
        endpoint = f"{WORKSPACE}/teams/{team['id']}/libraries/{library['id']}/documents/{document['id']}/collaboration"
        def connect(headers):
            return client.websocket_connect(endpoint, subprotocols=['k-collaboration', 'token.' + headers['Authorization'].removeprefix('Bearer ')])
        with pytest.raises(WebSocketDisconnect):
            with connect(reader_headers):
                pass
        with connect(owner) as socket:
            snapshot = socket.receive_json()
            assert snapshot['published']['title'] == '安装说明.txt'
            assert snapshot['published']['content'] == initial
            assert socket.receive_json()['type'] == 'presence'
            doc = Doc()
            doc.apply_update(base64.b64decode(snapshot['update']))
            before = doc.get_state()
            doc.get('body', type=Text).insert(0, '修订版\n')
            socket.send_json({'type': 'update', 'id': 'edit', 'update': base64.b64encode(doc.get_update(before)).decode()})
            assert socket.receive_json()['type'] == 'ack'
            socket.send_json({'type': 'publish', 'id': 'save'})
            assert socket.receive_json()['type'] == 'published'
            saved = socket.receive_json()
            assert saved['type'] == 'saved' and saved['published']['revision'] == 1
        result = _wait_for_document(client, docs, owner, document['id'], 'COMPLETED')
        assert result['name'] == '安装说明.txt' and result['suffix'] == 'txt'
        assert not result['authored'] and result['revision'] == 1
        assert client.get(doc_path, headers=reader_headers).content.decode('utf-8') == '修订版\n' + initial
