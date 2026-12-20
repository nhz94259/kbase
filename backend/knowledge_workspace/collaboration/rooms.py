"""Connection-local peer identity; all shared state lives in PostgreSQL."""

from dataclasses import dataclass, field
from uuid import uuid4

from fastapi import WebSocket
from ..access.accounts import User


@dataclass
class Peer:
    socket: WebSocket
    token_hash: str
    user: User
    id: str = field(default_factory=lambda: uuid4().hex)
    selection: dict[str, str] | None = None
