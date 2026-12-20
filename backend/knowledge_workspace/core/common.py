"""Shared API response and identifier conventions."""

from datetime import datetime, timezone
from uuid import uuid4


class APIError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def ok(data=None, message="成功"):
    return {"code": 0, "data": data, "message": message}


def new_id() -> str:
    return uuid4().hex


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
