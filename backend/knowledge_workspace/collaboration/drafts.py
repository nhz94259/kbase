"""Durable Yjs-compatible drafts, authorization, update and publishing."""
from __future__ import annotations
import base64
import binascii
import json
import time
from pycrdt import Doc, Text

from ..access.accounts import user_from_row
from ..access.permissions import EditorRoles, require_library_in_transaction
from ..core.common import APIError, now
from ..core.database import Database
from ..documents.content import editable_text_content, save_markdown_revision
from ..documents.repository import get_document, is_text_editable
from ..documents.schemas import MarkdownUpdate


MaxUpdateBytes = 16 * 1024 * 1024


def _encode(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _decode(value: object) -> bytes:
    if not isinstance(value, str) or len(value) > MaxUpdateBytes * 4 // 3 + 8:
        raise APIError(400, "协同更新格式无效或过大")
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise APIError(400, "协同更新格式无效") from exc


def authorize_collaborator(conn, token_hash: str, team_id: str, library_id: str, document_id: str):
    session = conn.execute(
        """SELECT u.id,u.account,u.nickname FROM sessions s JOIN users u ON u.id=s.user_id
           WHERE s.token_hash=? AND s.expires_at>?""",
        (token_hash, now()),
    ).fetchone()
    if session is None:
        raise APIError(401, "登录已过期")
    user = user_from_row(session)
    require_library_in_transaction(conn, user.id, library_id, team_id, EditorRoles)
    document = get_document(conn, library_id, document_id)
    if not is_text_editable(document):
        raise APIError(400, "此文件格式或大小不支持协同写作")
    return user, document


def _published(db: Database, document) -> dict:
    return editable_text_content(db, document)


def _load_doc(conn, db: Database, document) -> Doc:
    row = conn.execute(
        "SELECT state FROM document_collaboration WHERE document_id=?", (document["id"],),
    ).fetchone()
    if row is not None:
        doc = Doc()
        doc.apply_update(bytes(row["state"]))
        return doc
    published = _published(db, document)
    doc = Doc({"title": Text(published["title"]), "body": Text(published["content"])})
    conn.execute(
        "INSERT INTO document_collaboration(document_id,state,updated_at) VALUES(?,?,?)",
        (document["id"], doc.get_update(), now()),
    )
    return doc


def _snapshot(db, token_hash, team_id, library_id, document_id):
    with db.transaction(write=True) as conn:
        user, document = authorize_collaborator(conn, token_hash, team_id, library_id, document_id)
        doc = _load_doc(conn, db, document)
        return user, {
            "type": "state", "update": _encode(doc.get_update()),
            "vector": _encode(doc.get_state()), "published": _published(db, document),
        }


def _apply(db, peer, team_id, library_id, document_id, data):
    update = _decode(data.get("update"))
    with db.transaction(write=True) as conn:
        _, document = authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
        doc = _load_doc(conn, db, document)
        try:
            doc.apply_update(update)
            title = str(doc.get("title", type=Text))
            content = str(doc.get("body", type=Text))
            state = doc.get_update()
        except Exception as exc:
            raise APIError(400, "无法解析协同更新") from exc
        if not document["authored"] and title != document["name"]:
            raise APIError(400, "导入文件名称不可在正文编辑器中修改")
        if len(title) > 255 or len(content) > 1_000_000 or len(state) > MaxUpdateBytes:
            raise APIError(400, "文档超出协同编辑大小限制")
        conn.execute(
            "UPDATE document_collaboration SET state=?,updated_at=? WHERE document_id=?",
            (state, now(), document_id),
        )
        result = {"type": "update", "update": _encode(update), "vector": _encode(doc.get_state())}
        conn.execute("INSERT INTO collaboration_events(document_id,peer_id,data,created_at) VALUES(?,?,?,?)",
                     (document_id,peer.id,json.dumps(result),time.time()))
        return result


def _publish(db, peer, team_id, library_id, document_id):
    with db.transaction(write=True) as conn:
        user, document = authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
        doc = _load_doc(conn, db, document)
        published = _published(db, document)
        title = str(doc.get("title", type=Text)).strip()
        body = str(doc.get("body", type=Text))
        if not title:
            raise APIError(400, "文档标题不能为空")
        revision = document["revision"]
    if title != published["title"] or body != published["content"]:
        result = save_markdown_revision(
            db, user.id, team_id, library_id, document_id,
            MarkdownUpdate(title=title, content=body, revision=revision),
            collaborative=True,
        )
        revision = result["revision"]
    return {"type": "published", "published": {"revision": revision, "title": title, "content": body}}


def _selection(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {"anchor", "focus"}:
        raise APIError(400, "无效的协同消息")
    for position in value.values():
        if not isinstance(position, str) or len(position) > 256 or not _decode(position):
            raise APIError(400, "无效的协同消息")
    return value
