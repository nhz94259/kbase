"""Shared durable CRDT event log and expiring cross-process presence."""

import json
import time

from ..core.common import APIError
from .drafts import authorize_collaborator, _load_doc, _published, _encode

PRESENCE_LEASE = 15


def _presence(conn, document_id):
    rows = conn.execute(
        """SELECT peer_id,user_id,name,selection FROM collaboration_presence
           WHERE document_id=? AND expires_at>? ORDER BY peer_id""",
        (document_id, time.time()),
    ).fetchall()
    members = {row["user_id"]: {"id": row["user_id"], "name": row["name"]} for row in rows}
    selections = [{"peerId": row["peer_id"], "userId": row["user_id"], "name": row["name"], **json.loads(row["selection"])} for row in rows if row["selection"]]
    return {"type": "presence", "members": list(members.values()), "selections": selections}


def join(db, peer, team_id, library_id, document_id):
    with db.transaction(write=True) as conn:
        user, document = authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
        doc = _load_doc(conn, db, document)
        cursor = conn.execute("SELECT COALESCE(MAX(id),0) FROM collaboration_events WHERE document_id=?", (document_id,)).fetchone()[0]
        conn.execute(
            """INSERT INTO collaboration_presence(document_id,peer_id,user_id,name,expires_at,last_event_id)
               VALUES(?,?,?,?,?,?)""",
            (document_id, peer.id, user.id, user.nickname, time.time() + PRESENCE_LEASE, cursor),
        )
        state = {"type": "state", "update": _encode(doc.get_update()), "vector": _encode(doc.get_state()), "published": _published(db, document), "peerId": peer.id}
        return state, cursor, _presence(conn, document_id)


def poll(db, peer, team_id, library_id, document_id, cursor, revision):
    with db.transaction() as conn:
        _, document = authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
        if not conn.execute("SELECT 1 FROM collaboration_presence WHERE peer_id=? AND expires_at>?", (peer.id, time.time())).fetchone():
            raise APIError(409, "协同连接已过期，请重新连接")
        rows = conn.execute(
            """SELECT id,peer_id,data FROM collaboration_events WHERE document_id=? AND id>?
               ORDER BY id LIMIT 100""",
            (document_id, cursor),
        ).fetchall()
        presence = _presence(conn, document_id)
        changed = document["revision"] != revision
    published = None
    if changed:
        with db.transaction(write=True) as conn:
            _, document = authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
            published = {"type": "published", "published": _published(db, document)}
    return rows, presence, published


def _prune(conn, document_id):
    conn.execute("DELETE FROM collaboration_presence WHERE document_id=? AND expires_at<=?", (document_id, time.time()))
    minimum = conn.execute("SELECT MIN(last_event_id) FROM collaboration_presence WHERE document_id=?", (document_id,)).fetchone()[0]
    if minimum is None:
        conn.execute("DELETE FROM collaboration_events WHERE document_id=?", (document_id,))
    else:
        conn.execute("DELETE FROM collaboration_events WHERE document_id=? AND id<=?", (document_id, minimum))


def heartbeat(db, peer, team_id, library_id, document_id, cursor):
    with db.transaction(write=True) as conn:
        authorize_collaborator(conn, peer.token_hash, team_id, library_id, document_id)
        timestamp = time.time()
        if not conn.execute(
            """UPDATE collaboration_presence SET selection=?,expires_at=?,last_event_id=?
               WHERE peer_id=? AND expires_at>?""",
            (json.dumps(peer.selection) if peer.selection else None, timestamp + PRESENCE_LEASE, cursor, peer.id, timestamp),
        ).rowcount:
            raise APIError(409, "协同连接已过期，请重新连接")
        _prune(conn, document_id)


def leave(db, peer, document_id):
    with db.transaction(write=True) as conn:
        conn.execute("DELETE FROM collaboration_presence WHERE peer_id=?", (peer.id,))
        _prune(conn, document_id)
