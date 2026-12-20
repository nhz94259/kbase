"""Authenticated WebSockets using a shared CRDT log and presence leases."""

from __future__ import annotations

import asyncio
import json
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from ..access.accounts import hash_session_token
from ..core.common import APIError
from .drafts import MaxUpdateBytes, authorize_collaborator, _apply, _publish, _selection
from .rooms import Peer
from . import bus

router = APIRouter(prefix="/api/v1")
Protocol = "k-collaboration"


async def _send(peer: Peer, message: dict):
    await asyncio.wait_for(peer.socket.send_json(message), timeout=3)


def _authorize(db, token_hash, team_id, library_id, document_id):
    with db.transaction() as conn:
        return authorize_collaborator(conn, token_hash, team_id, library_id, document_id)[0]


@router.websocket("/knowledge-workspace/teams/{team_id}/libraries/{library_id}/documents/{document_id}/collaboration")
async def collaborate(websocket: WebSocket, team_id: str, library_id: str, document_id: str):
    db = websocket.app.state.db
    protocols = websocket.scope.get("subprotocols", [])
    token = next((p.removeprefix("token.") for p in protocols if p.startswith("token.")), "")
    if not token or Protocol not in protocols:
        await websocket.close(code=4401)
        return
    token_hash = hash_session_token(token)
    try:
        user = await asyncio.to_thread(_authorize, db, token_hash, team_id, library_id, document_id)
    except APIError:
        await websocket.close(code=4403)
        return
    peer = Peer(websocket, token_hash, user)
    args = (db, peer, team_id, library_id, document_id)
    receive_task = None
    try:
        await websocket.accept(subprotocol=Protocol)
        state, cursor, presence = await asyncio.to_thread(bus.join, *args)
        revision = state["published"]["revision"]
        await _send(peer, state)
        await _send(peer, presence)
        last_heartbeat = time.monotonic()
        receive_task = asyncio.create_task(websocket.receive_text())
        while True:
            ready, _ = await asyncio.wait([receive_task], timeout=0.12)
            if ready:
                raw = receive_task.result()
                receive_task = asyncio.create_task(websocket.receive_text())
                if len(raw) > MaxUpdateBytes * 4 // 3 + 1024:
                    await websocket.close(code=1009)
                    break
                message = None
                try:
                    message = json.loads(raw)
                    if not isinstance(message, dict):
                        raise APIError(400, "无效的协同消息")
                    kind = message.get("type")
                    if kind == "update":
                        result = await asyncio.to_thread(_apply, *args, message)
                        await _send(peer, {"type": "ack", "id": message.get("id"), "vector": result["vector"]})
                    elif kind == "publish":
                        result = await asyncio.to_thread(_publish, *args)
                        revision = result["published"]["revision"]
                        await _send(peer, result)
                        await _send(peer, {"type": "saved", "id": message.get("id"), "published": result["published"]})
                    elif kind == "selection":
                        peer.selection = _selection(message.get("selection"))
                        await asyncio.to_thread(bus.heartbeat, *args, cursor)
                        last_heartbeat = time.monotonic()
                    else:
                        raise APIError(400, "未知协同操作")
                except APIError as exc:
                    await _send(peer, {"type": "error", "id": message.get("id") if isinstance(message, dict) else None, "message": exc.message, "status": exc.status})
                    if exc.status in (401, 403):
                        await websocket.close(code=4403)
                        break
                except (ValueError, TypeError):
                    await _send(peer, {"type": "error", "message": "无效协同消息", "status": 400})

            events, new_presence, published = await asyncio.to_thread(bus.poll, *args, cursor, revision)
            for event in events:
                if event["peer_id"] != peer.id:
                    await _send(peer, json.loads(event["data"]))
                cursor = event["id"]
            if published:
                await _send(peer, published)
                revision = published["published"]["revision"]
            if new_presence != presence:
                await _send(peer, new_presence)
                presence = new_presence
            if events or time.monotonic() - last_heartbeat > 4:
                await asyncio.to_thread(bus.heartbeat, *args, cursor)
                last_heartbeat = time.monotonic()
    except (WebSocketDisconnect, RuntimeError, OSError, asyncio.TimeoutError):
        pass
    except APIError as exc:
        try:
            await websocket.close(code=4403 if exc.status in (401, 403) else 1012)
        except (RuntimeError, OSError, WebSocketDisconnect):
            pass
    finally:
        if receive_task:
            receive_task.cancel()
        bus.leave(db, peer, document_id)
