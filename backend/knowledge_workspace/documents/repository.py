"""Document metadata, authorized access, filesystem resources and naming."""
from __future__ import annotations
import logging
import sqlite3
from pathlib import Path
from fastapi import Request

from ..access.accounts import User
from ..access.permissions import require_library
from ..core.common import APIError
from ..core.database import database_from_request
from ..ingestion.parsers import SUPPORTED_SUFFIXES

logger = logging.getLogger(__name__)


ACTIVE_STATUSES = ("CREATED", "SCHEDULED", "RUNNING", "STOPPING")


EDITABLE_TEXT_SUFFIXES = {".txt", ".md", ".markdown", ".csv", ".tsv", ".json"}


MAX_EDITABLE_TEXT_BYTES = 4_000_000


def authorize_document_access(
    request: Request,
    user: User,
    library_id: str,
    write: bool = False,
    require_team_header: bool = True,
):
    team_id = request.headers.get("X-Knowledge-Workspace-Team")
    if not team_id and require_team_header:
        raise APIError(403, "请先选择要访问的团队")
    return require_library(
        database_from_request(request),
        user.id,
        library_id,
        team_id=team_id,
        write=write,
    )


def validate_filename(filename: str | None) -> str:
    name = (filename or "").strip()
    if (
        not name
        or name in {".", ".."}
        or len(name) > 255
        or any(c in name for c in "/\\")
        or any(ord(c) < 32 for c in name)
    ):
        raise APIError(400, "文件名无效")
    if Path(name).suffix.lower() not in SUPPORTED_SUFFIXES:
        raise APIError(400, "暂不支持该文件类型")
    return name


def normalize_parent_path(value: str) -> str:
    if not value:
        return ""
    # Browser directory uploads use slash-delimited relative paths.
    normalized = value.replace("\\", "/")
    segments = normalized.split("/")
    if (
        len(normalized) > 1024
        or any(not segment or segment in {".", ".."} or len(segment) > 255 for segment in segments)
        or any(ord(character) < 32 for character in normalized)
        or ":" in segments[0]
    ):
        raise APIError(400, "文件夹相对路径无效")
    return "/".join(segments)


def is_text_editable(row: sqlite3.Row) -> bool:
    return bool(row["authored"]) or (Path(row["name"]).suffix.lower() in EDITABLE_TEXT_SUFFIXES and row["size"] <= MAX_EDITABLE_TEXT_BYTES)


def document_data(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "dataset_id": row["library_id"],
        "name": row["name"],
        "location": row["parent_path"],
        "parent_path": row["parent_path"],
        "size": row["size"],
        "type": row["mime_type"],
        "suffix": Path(row["name"]).suffix.lstrip(".").lower(),
        "thumbnail": "",
        "source_type": "authored" if row["authored"] else "local",
        "authored": bool(row["authored"]),
        "text_editable": is_text_editable(row),
        "revision": row["revision"],
        "published_revision": row["published_revision"],
        "index_target_model": row["index_target_model"],
        "ingestion_stage": row["ingestion_stage"],
        "retry_count": row["retry_count"],
        "retry_at": row["retry_at"],
        "create_date": row["created_at"],
        "update_date": row["updated_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "ingestion_status": row["ingestion_status"],
        "progress": row["progress"],
        "progress_msg": row["progress_msg"],
        "chunk_count": row["chunk_count"],
        "image_count": row["image_count"],
    }


def markdown_name(title: str) -> str:
    title = title.strip()
    if not title or title in {".", ".."}:
        raise APIError(400, "请输入有效的文档标题")
    return validate_filename((title[:-3] if title.lower().endswith(".md") else title) + ".md")


def check_document_name(
    conn: sqlite3.Connection, library_id: str, parent: str, name: str,
    document_id: str = "",
) -> None:
    if conn.execute(
        "SELECT 1 FROM documents WHERE library_id=? AND parent_path=? AND name=? AND id<>?",
        (library_id, parent, name, document_id),
    ).fetchone():
        raise APIError(409, "该分组下已有同名文档")


def remove_resource(directory: Path, stored_name: str) -> None:
    try:
        path = (directory / stored_name).resolve()
        if path.is_relative_to(directory.resolve()):
            path.unlink(missing_ok=True)
    except OSError:
        logger.warning("无法移除已替换的文档资源")


def get_document(conn: sqlite3.Connection, library_id: str, document_id: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM documents WHERE library_id=? AND id=?",
        (library_id, document_id),
    ).fetchone()
    if row is None:
        raise APIError(404, "文档不存在")
    return row


def resource_path(directory: Path, stored_name: str) -> Path:
    path = (directory / stored_name).resolve()
    if not path.is_relative_to(directory.resolve()) or not path.is_file():
        raise APIError(404, "文件不存在")
    return path
