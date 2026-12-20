"""File upload, list, parsing requests and document/image resources."""
from __future__ import annotations
import hashlib
import json
import mimetypes
import time
from pathlib import Path
from typing import Annotated
from urllib.parse import quote
from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import FileResponse, Response

from ..access.accounts import User, current_user
from ..access.library_tokens import is_library_token, library_token_hash, require_library_token
from ..core.common import APIError, new_id, now, ok
from ..core.database import database_from_request
from .directory import directory_paths
from ..ingestion.queue import reset_revision, schedule
from .repository import ACTIVE_STATUSES, authorize_document_access, get_document, document_data, validate_filename, normalize_parent_path, resource_path, remove_resource
from .schemas import ParseRequest

router = APIRouter(prefix="/api/v1")


MAX_UPLOAD_BYTES = 100 * 1024 * 1024


UPLOAD_BUFFER_SIZE = 1024 * 1024


@router.get("/datasets/{library_id}/documents")
def list_documents(
    library_id: str,
    request: Request,
    user: Annotated[User, Depends(current_user)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=1000)] = 30,
    keywords: Annotated[str, Query(max_length=1024)] = "",
    id: str | None = None,
    ids: Annotated[list[str] | None, Query()] = None,
    bracket_ids: Annotated[list[str] | None, Query(alias="ids[]")] = None,
):
    authorize_document_access(request, user, library_id)
    conditions = ["library_id=?"]
    params: list[str | int] = [library_id]
    requested_ids = list(dict.fromkeys(([id] if id else []) + (ids or []) + (bracket_ids or [])))
    if requested_ids:
        if len(requested_ids) > 1000:
            raise APIError(400, "文档编号过多")
        conditions.append(f"id IN ({','.join('?' for _ in requested_ids)})")
        params.extend(requested_ids)
    if keywords.strip():
        conditions.append("(instr(lower(name),lower(?)) > 0 OR instr(lower(parent_path),lower(?)) > 0)")
        params.extend([keywords.strip(), keywords.strip()])
    where = " AND ".join(conditions)
    with database_from_request(request).transaction() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM documents WHERE {where}", params).fetchone()[0]
        docs = conn.execute(
            f"SELECT * FROM documents WHERE {where} ORDER BY created_at DESC,id LIMIT ? OFFSET ?",
            [*params, page_size, (page - 1) * page_size],
        ).fetchall()
        summary = conn.execute(
            f"""SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN published_revision IS NOT NULL AND EXISTS (SELECT 1 FROM chunks c WHERE c.document_id=documents.id AND c.embedding_model=?) THEN 1 ELSE 0 END), 0) AS indexed,
            COALESCE(SUM(CASE WHEN ingestion_status IN ({','.join('?' for _ in ACTIVE_STATUSES)}) THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN ingestion_status IN ('FAILED','STOPPED') THEN 1 ELSE 0 END), 0) AS failed,
            COALESCE(SUM(image_count), 0) AS images
            FROM documents WHERE library_id=?""",
            (request.app.state.models.embedding_model, *ACTIVE_STATUSES, library_id),
        ).fetchone()
        groups = conn.execute(
            "SELECT path FROM document_groups WHERE library_id=? ORDER BY path", (library_id,)
        ).fetchall()
        paths = directory_paths(conn, library_id)
        order = conn.execute(
            "SELECT node_id,position FROM directory_order WHERE library_id=?", (library_id,)
        ).fetchall()
    return ok({
        "docs": [document_data(row) for row in docs],
        "groups": [row["path"] for row in groups],
        "directory_paths": sorted(paths),
        "directory_order": {row["node_id"]: row["position"] for row in order},
        "total": total,
        "has_active_tasks": summary["active"] > 0,
        "summary": dict(summary),
    })


@router.post("/datasets/{library_id}/documents")
def upload_document(
    library_id: str,
    request: Request,
    user: Annotated[User, Depends(current_user)],
    file: Annotated[UploadFile, File()],
    parent_path: Annotated[str, Form()] = "",
    replace_existing: Annotated[bool, Form()] = False,
):
    authorize_document_access(request, user, library_id, write=True)
    name = validate_filename(file.filename)
    parent = normalize_parent_path(parent_path)
    db = database_from_request(request)
    document_id = new_id()
    source_name = document_id + Path(name).suffix.lower()
    source = db.files / source_name
    temporary = db.files / f".{document_id}.upload"
    checksum = hashlib.sha256()
    size = 0
    published = False
    try:
        with temporary.open("xb") as output:
            while chunk := file.file.read(UPLOAD_BUFFER_SIZE):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise APIError(413, "文件超过 100 MB 大小限制")
                checksum.update(chunk)
                output.write(chunk)
        if not size:
            raise APIError(400, "不能导入空文件")
        digest = checksum.hexdigest()
        timestamp = now()
        # Publishing the file and metadata is serialized with duplicate detection
        # and membership changes. An identical request can be retried safely.
        with db.transaction(write=True) as conn:
            authorize_document_access(request, user, library_id, write=True)
            existing = conn.execute(
                "SELECT * FROM documents WHERE library_id=? AND parent_path=? AND name=?",
                (library_id, parent, name),
            ).fetchone()
            if existing and existing["sha256"] == digest:
                schedule(conn, library_id, request.app.state.models.embedding_model, [existing["id"]])
                result = get_document(conn, library_id, existing["id"])
                return ok([document_data(result)])
            staged_files = []
            if existing:
                if not replace_existing:
                    raise APIError(409, "该文档库的相同文件夹下已有同名文件，请明确选择替换或修改文件名")
                if existing["authored"] or conn.execute("SELECT 1 FROM document_collaboration WHERE document_id=?", (existing["id"],)).fetchone():
                    raise APIError(409, "在线或协同文档请通过编辑器更新")
                document_id = existing["id"]
                temporary.replace(source)
                conn.execute(
                    """UPDATE documents SET size=?,source_path=?,sha256=?,revision=revision+1,updated_at=?
                       WHERE id=?""",
                    (size, source_name, digest, timestamp, document_id),
                )
                staged_files = reset_revision(conn, document_id, True)
            else:
                temporary.replace(source)
                conn.execute(
                    """INSERT INTO documents(id,library_id,name,parent_path,size,mime_type,source_path,sha256,
                       ingestion_status,progress,progress_msg,created_at,updated_at,queued_at)
                       VALUES(?,?,?,?,?,?,?,?,'SCHEDULED',0,'等待解析',?,?,?)""",
                    (document_id, library_id, name, parent, size,
                     mimetypes.guess_type(name)[0] or "application/octet-stream",
                     source_name, digest, timestamp, timestamp, time.time()),
                )
            conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (timestamp, library_id))
            result = get_document(conn, library_id, document_id)
        published = True
        if existing and existing["ingestion_status"] != "RUNNING":
            remove_resource(db.files, existing["source_path"])
        for filename in staged_files:
            remove_resource(db.images, filename)
        return ok([document_data(result)])
    finally:
        temporary.unlink(missing_ok=True)
        if not published:
            source.unlink(missing_ok=True)


@router.post("/datasets/{library_id}/documents/parse")
def schedule_ingestion(
    library_id: str,
    body: ParseRequest,
    request: Request,
    user: Annotated[User, Depends(current_user)],
):
    db = database_from_request(request)
    requested_ids = list(dict.fromkeys(body.document_ids))
    placeholders = ",".join("?" for _ in requested_ids)
    with db.transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        matches = conn.execute(
            f"SELECT id FROM documents WHERE library_id=? AND id IN ({placeholders})",
            (library_id, *requested_ids),
        ).fetchall()
        if len(matches) != len(requested_ids):
            raise APIError(403, "所选文档不属于该文档库")
        schedule(conn, library_id, request.app.state.models.embedding_model, requested_ids)
    return ok({"success_count": len(requested_ids)})


@router.post("/datasets/{library_id}/documents/reindex")
def reindex_library(library_id: str, request: Request, user: Annotated[User, Depends(current_user)]):
    with database_from_request(request).transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        count = schedule(conn, library_id, request.app.state.models.embedding_model)
    return ok({"scheduled_count": count})


@router.get("/datasets/{library_id}/indexing")
def indexing_status(library_id: str, request: Request, user: Annotated[User, Depends(current_user)]):
    authorize_document_access(request, user, library_id)
    timestamp = time.time()
    with database_from_request(request).transaction() as conn:
        row = conn.execute(
            """SELECT COUNT(*) AS total,
               COUNT(CASE WHEN ingestion_status='SCHEDULED' AND retry_at<=? THEN 1 END) AS queued,
               COUNT(CASE WHEN ingestion_status='SCHEDULED' AND retry_at>? THEN 1 END) AS retrying,
               COUNT(CASE WHEN ingestion_status='RUNNING' THEN 1 END) AS running,
               COUNT(CASE WHEN ingestion_status='FAILED' THEN 1 END) AS failed,
               COUNT(CASE WHEN published_revision IS NOT NULL THEN 1 END) AS indexed,
               MIN(CASE WHEN ingestion_status='SCHEDULED' THEN queued_at END) AS oldest
               FROM documents WHERE library_id=?""",
            (timestamp,timestamp,library_id),
        ).fetchone()
    result = dict(row)
    oldest = result.pop("oldest")
    result["oldest_wait_seconds"] = max(0, timestamp-oldest) if oldest and oldest>0 else 0
    return ok(result)


@router.get("/datasets/{library_id}/documents/{document_id}/chunks")
def list_chunks(
    library_id: str,
    document_id: str,
    request: Request,
    user: Annotated[User, Depends(current_user)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=1000)] = 30,
):
    authorize_document_access(request, user, library_id)
    with database_from_request(request).transaction() as conn:
        get_document(conn, library_id, document_id)
        count = conn.execute("SELECT COUNT(*) FROM chunks WHERE document_id=?", (document_id,)).fetchone()[0]
        rows = conn.execute(
            """SELECT id,content,page,positions,image_refs FROM chunks
               WHERE document_id=? ORDER BY ordinal LIMIT ? OFFSET ?""",
            (document_id, page_size, (page - 1) * page_size),
        ).fetchall()
    chunks = []
    for row in rows:
        image_refs = json.loads(row["image_refs"])
        chunks.append({
            "chunk_id": row["id"],
            "content": row["content"],
            "page": row["page"],
            "positions": json.loads(row["positions"]),
            "image_refs": image_refs,
            "image_id": image_refs[0]["image_id"] if image_refs else "",
        })
    return ok({"chunks": chunks, "total": count})


@router.get("/datasets/{library_id}/documents/{document_id}")
def download_document(
    library_id: str,
    document_id: str,
    request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id)
    db = database_from_request(request)
    with db.transaction(write=True) as conn:
        row = get_document(conn, library_id, document_id)
        if row["authored"]:
            # Online documents are bounded and their old sources are removed on edits.
            payload = resource_path(db.files, row["source_path"]).read_bytes()
            return Response(
                payload,
                media_type=row["mime_type"],
                headers={
                    "Content-Disposition": f"attachment; filename*=UTF-8''{quote(row['name'])}",
                    "X-Content-Type-Options": "nosniff",
                },
            )
    return FileResponse(
        resource_path(db.files, row["source_path"]),
        filename=row["name"],
        media_type=row["mime_type"],
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.get("/knowledge-workspace/images/{image_id}")
def get_image(
    image_id: str,
    request: Request,
):
    db = database_from_request(request)
    token_hash = library_token_hash(request) if is_library_token(request) else None
    user = current_user(request) if token_hash is None else None
    with db.transaction() as conn:
        if token_hash is not None:
            library = require_library_token(conn, token_hash)
            row = conn.execute(
                "SELECT i.*,d.library_id FROM images i JOIN documents d ON d.id=i.document_id WHERE i.id=? AND d.library_id=?",
                (image_id, library["id"]),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT i.*,d.library_id FROM images i JOIN documents d ON d.id=i.document_id WHERE i.id=?",
                (image_id,),
            ).fetchone()
        if row is None:
            raise APIError(404, "图片不存在")
        if user is not None:
            authorize_document_access(request, user, row["library_id"], require_team_header=False)
    return FileResponse(
        resource_path(db.images, row["file_path"]),
        media_type=row["mime_type"],
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
