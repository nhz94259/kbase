"""Library directory groups, location changes, and persistent ordering."""
from __future__ import annotations
import sqlite3
from typing import Annotated
from fastapi import APIRouter, Depends, Request

from ..access.accounts import User, current_user
from ..core.common import APIError, now, ok
from ..core.database import database_from_request
from .repository import authorize_document_access, check_document_name, get_document, document_data, normalize_parent_path
from .schemas import DirectoryMove, DocumentLocation, GroupCreate, GroupUpdate

router = APIRouter(prefix="/api/v1")


def directory_paths(conn: sqlite3.Connection, library_id: str) -> set[str]:
    rows = conn.execute(
        """SELECT path FROM document_groups WHERE library_id=?
           UNION SELECT parent_path AS path FROM documents WHERE library_id=? AND parent_path<>''""",
        (library_id, library_id),
    ).fetchall()
    paths = set()
    for row in rows:
        parts = row["path"].split("/")
        paths.update("/".join(parts[:length]) for length in range(1, len(parts) + 1))
    return paths


def group_exists(conn: sqlite3.Connection, library_id: str, path: str) -> bool:
    if not path:
        return True
    prefix = path + "/"
    # Local folder imports already establish implicit directory paths.
    for table, column in (("document_groups", "path"), ("documents", "parent_path")):
        if conn.execute(
            f"SELECT 1 FROM {table} WHERE library_id=? AND ({column}=? OR substr({column},1,?)=?) LIMIT 1",
            (library_id, path, len(prefix), prefix),
        ).fetchone():
            return True
    return False


def require_group(conn: sqlite3.Connection, library_id: str, path: str) -> None:
    if not group_exists(conn, library_id, path):
        raise APIError(404, "所选分组不存在")


@router.post("/datasets/{library_id}/groups")
def create_group(
    library_id: str, body: GroupCreate, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id, write=True)
    name = body.name.strip()
    if not name or "/" in name or "\\" in name:
        raise APIError(400, "请输入有效的分组名称")
    parent = normalize_parent_path(body.parent_path)
    path = normalize_parent_path(f"{parent}/{name}" if parent else name)
    with database_from_request(request).transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        require_group(conn, library_id, parent)
        if group_exists(conn, library_id, path):
            raise APIError(409, "该位置已有同名分组")
        conn.execute(
            "INSERT INTO document_groups(library_id,path,created_at) VALUES(?,?,?)",
            (library_id, path, now()),
        )
        conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now(), library_id))
    return ok({"path": path})


def _relocate_group(
    conn: sqlite3.Connection, library_id: str, old_path: str, name: str, parent: str,
) -> str:
    if not old_path or not name or "/" in name or "\\" in name:
        raise APIError(400, "请输入有效的分组名称")
    new_path = normalize_parent_path(f"{parent}/{name}" if parent else name)
    require_group(conn, library_id, old_path)
    require_group(conn, library_id, parent)
    if new_path == old_path:
        return old_path
    if parent == old_path or parent.startswith(old_path + "/"):
        raise APIError(400, "不能将分组移动到自身或子分组")
    if group_exists(conn, library_id, new_path):
        raise APIError(409, "目标位置已有同名分组")
    old_parent = old_path.rpartition("/")[0]
    if old_parent and old_parent != parent:
        conn.execute(
            "INSERT INTO document_groups(library_id,path,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING",
            (library_id, old_parent, now()),
        )
    prefix = old_path + "/"
    for table, column in (("document_groups", "path"), ("documents", "parent_path")):
        conn.execute(
            f"UPDATE {table} SET {column}=?||substr({column},?) WHERE library_id=? AND ({column}=? OR substr({column},1,?)=?)",
            (new_path, len(old_path) + 1, library_id, old_path, len(prefix), prefix),
        )
    conn.execute(
        "INSERT INTO document_groups(library_id,path,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING",
        (library_id, new_path, now()),
    )
    old_key, new_key = f"g:{old_path}", f"g:{new_path}"
    conn.execute(
        """UPDATE directory_order SET node_id=?||substr(node_id,?)
           WHERE library_id=? AND (node_id=? OR substr(node_id,1,?)=?)""",
        (new_key, len(old_key) + 1, library_id, old_key, len(old_key) + 1, old_key + "/"),
    )
    if old_parent != parent:
        conn.execute("DELETE FROM directory_order WHERE library_id=? AND node_id=?", (library_id, new_key))
    return new_path


def _relocate_document(
    conn: sqlite3.Connection, library_id: str, document_id: str, parent: str,
) -> None:
    document = get_document(conn, library_id, document_id)
    require_group(conn, library_id, parent)
    check_document_name(conn, library_id, parent, document["name"], document_id)
    old_parent = document["parent_path"]
    if old_parent == parent:
        return
    if old_parent:
        conn.execute(
            "INSERT INTO document_groups(library_id,path,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING",
            (library_id, old_parent, now()),
        )
    conn.execute("UPDATE documents SET parent_path=? WHERE id=?", (parent, document_id))
    conn.execute("DELETE FROM directory_order WHERE library_id=? AND node_id=?", (library_id, f"d:{document_id}"))


@router.patch("/datasets/{library_id}/groups")
def update_group(
    library_id: str, body: GroupUpdate, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id, write=True)
    with database_from_request(request).transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        new_path = _relocate_group(conn, library_id, normalize_parent_path(body.path), body.name.strip(), normalize_parent_path(body.parent_path))
        conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now(), library_id))
    return ok({"path": new_path})


@router.patch("/datasets/{library_id}/documents/{document_id}/location")
def move_document(
    library_id: str, document_id: str, body: DocumentLocation, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id, write=True)
    with database_from_request(request).transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        _relocate_document(conn, library_id, document_id, normalize_parent_path(body.parent_path))
        conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now(), library_id))
        result = get_document(conn, library_id, document_id)
    return ok(document_data(result))


@router.patch("/datasets/{library_id}/directory/move")
def move_directory_node(
    library_id: str, body: DirectoryMove, request: Request,
    user: Annotated[User, Depends(current_user)],
):
    authorize_document_access(request, user, library_id, write=True)
    parent = normalize_parent_path(body.parent_path)
    kind, _, identifier = body.node_id.partition(":")
    with database_from_request(request).transaction(write=True) as conn:
        authorize_document_access(request, user, library_id, write=True)
        if kind == "g":
            old_path = normalize_parent_path(identifier)
            new_path = _relocate_group(conn, library_id, old_path, old_path.rsplit("/", 1)[-1], parent)
            moved_id = f"g:{new_path}"
        elif kind == "d":
            _relocate_document(conn, library_id, identifier, parent)
            moved_id = body.node_id
        else:
            raise APIError(400, "无效的目录节点")
        siblings = {
            f"g:{path}" for path in directory_paths(conn, library_id)
            if path.rpartition("/")[0] == parent
        }
        siblings.update(
            f"d:{row['id']}" for row in conn.execute(
                "SELECT id FROM documents WHERE library_id=? AND parent_path=?", (library_id, parent),
            )
        )
        if moved_id not in siblings or set(body.ordered_ids) != siblings or len(body.ordered_ids) != len(siblings):
            raise APIError(409, "目录已更新，请刷新后重试")
        conn.executemany(
            """INSERT INTO directory_order(library_id,node_id,position) VALUES(?,?,?)
               ON CONFLICT(library_id,node_id) DO UPDATE SET position=excluded.position""",
            [(library_id, node_id, position) for position, node_id in enumerate(body.ordered_ids)],
        )
        conn.execute("UPDATE libraries SET updated_at=? WHERE id=?", (now(), library_id))
    return ok({"node_id": moved_id})
