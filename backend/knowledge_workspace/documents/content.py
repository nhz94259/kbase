"""Online document content and atomic published revisions."""
from __future__ import annotations
import hashlib
import sqlite3
from pathlib import Path
from typing import Annotated
from fastapi import APIRouter, Depends, Request

from ..access.accounts import User, current_user
from ..access.permissions import EditorRoles, require_library_in_transaction
from ..core.common import APIError, new_id, now, ok
from ..core.database import Database, database_from_request
from ..ingestion.parsers import read_plain_text
from ..ingestion.queue import reset_revision
from .directory import require_group
from .repository import (authorize_document_access, check_document_name, get_document, document_data,
                         markdown_name, normalize_parent_path, remove_resource, resource_path, is_text_editable)
from .schemas import MarkdownCreate, MarkdownUpdate

router = APIRouter(prefix="/api/v1")


@router.post("/datasets/{library_id}/documents/markdown")
def create_markdown(
    library_id: str, body: MarkdownCreate, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id, write=True)
    name = markdown_name(body.title)
    parent = normalize_parent_path(body.parent_path)
    db = database_from_request(request)
    document_id = new_id()
    source = db.files / (document_id + ".md")
    published = False
    try:
        with db.transaction(write=True) as conn:
            authorize_document_access(request, user, library_id, write=True)
            require_group(conn, library_id, parent)
            check_document_name(conn, library_id, parent, name)
            with source.open("xb"):
                pass
            timestamp = now()
            conn.execute(
                """INSERT INTO documents(id,library_id,name,parent_path,size,mime_type,source_path,sha256,
                   ingestion_status,progress_msg,authored,revision,created_at,updated_at)
                   VALUES(?,?,?,?,0,'text/markdown',?,?,'UNSTART','等待填写正文',1,1,?,?)""",
                (document_id, library_id, name, parent, source.name, hashlib.sha256(b"").hexdigest(), timestamp, timestamp),
            )
            conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (timestamp, library_id))
            result = get_document(conn, library_id, document_id)
        published = True
        return ok(document_data(result))
    finally:
        if not published:
            source.unlink(missing_ok=True)


@router.get("/datasets/{library_id}/documents/{document_id}/markdown")
def read_markdown(
    library_id: str, document_id: str, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id)
    db = database_from_request(request)
    # Keep the source file stable while an online edit may replace it.
    with db.transaction(write=True) as conn:
        document = get_document(conn, library_id, document_id)
        result = editable_text_content(db, document)
    return ok(result)


def editable_text_content(db: Database, document: sqlite3.Row) -> dict:
    if not is_text_editable(document):
        raise APIError(400, "此文件格式或大小不支持在线文本编辑")
    path = resource_path(db.files, document["source_path"])
    try:
        content = path.read_text(encoding="utf-8") if document["authored"] else read_plain_text(path)
    except (ValueError, UnicodeError) as exc:
        raise APIError(400, "无法读取文件文本编码") from exc
    if len(content) > 1_000_000:
        raise APIError(400, "文档正文超出 100 万字符")
    return {"title": document["name"].removesuffix(".md") if document["authored"] else document["name"],
            "content": content, "revision": document["revision"]}


def save_markdown_revision(
    db: Database, user_id: str, team_id: str, library_id: str,
    document_id: str, body: MarkdownUpdate, *, collaborative: bool = False,
) -> dict:
    payload = body.content.encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    source = None
    published = False
    queued = bool(body.content.strip())
    try:
        with db.transaction(write=True) as conn:
            require_library_in_transaction(conn, user_id, library_id, team_id, EditorRoles)
            current = get_document(conn, library_id, document_id)
            if not is_text_editable(current):
                raise APIError(400, "此文件格式或大小不支持在线文本编辑")
            if not current["authored"] and body.title != current["name"]:
                raise APIError(400, "导入文件的名称不可在正文编辑器中修改")
            name = markdown_name(body.title) if current["authored"] else current["name"]
            source = db.files / (new_id() + Path(name).suffix.lower())
            if not collaborative and conn.execute("SELECT 1 FROM document_collaboration WHERE document_id=?", (document_id,)).fetchone():
                raise APIError(409, "此文档已启用协同写作，请通过协同编辑保存")
            if current["revision"] != body.revision:
                raise APIError(409, "文档已被更新，请重新打开后再编辑")
            check_document_name(conn, library_id, current["parent_path"], name, document_id)
            if current["sha256"] == digest and current["name"] == name:
                return document_data(current)
            # A new immutable source is committed along with the revision and queue state.
            with source.open("xb") as output:
                output.write(payload)
            old_images = []
            if not queued:
                old_images = conn.execute("SELECT file_path FROM images WHERE document_id=?", (document_id,)).fetchall()
                conn.execute("DELETE FROM chunks WHERE document_id=?", (document_id,))
                conn.execute("DELETE FROM images WHERE document_id=?", (document_id,))
                conn.execute(
                    "UPDATE documents SET chunk_count=0,image_count=0,published_revision=NULL,published_name=NULL WHERE id=?",
                    (document_id,),
                )
            timestamp = now()
            conn.execute(
                """UPDATE documents SET name=?,size=?,source_path=?,sha256=?,revision=revision+1,
                   updated_at=? WHERE id=?""",
                (name, len(payload), source.name, digest, timestamp, document_id),
            )
            staged_files = reset_revision(conn, document_id, queued)
            conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (timestamp, library_id))
            result = get_document(conn, library_id, document_id)
        published = True
        if current["ingestion_status"] != "RUNNING":
            remove_resource(db.files, current["source_path"])
        for row in old_images:
            remove_resource(db.images, row["file_path"])
        for filename in staged_files:
            remove_resource(db.images, filename)
        return document_data(result)
    finally:
        if not published and source is not None:
            source.unlink(missing_ok=True)


@router.put("/datasets/{library_id}/documents/{document_id}/markdown")
def update_markdown(
    library_id: str, document_id: str, body: MarkdownUpdate, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    library = authorize_document_access(request, user, library_id, write=True)
    return ok(save_markdown_revision(
        database_from_request(request), user.id, library["team_id"],
        library_id, document_id, body,
    ))
