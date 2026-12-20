"""Bounded model admission with online-query priority and HTTP request pacing."""

from contextlib import contextmanager
import math
import os
from threading import Condition, Lock
import time

from ...core.common import APIError


class TransientModelError(APIError):
    def __init__(self, message: str, retry_after: float = 0):
        super().__init__(503, message)
        self.retry_after = retry_after


def config_number(key: str, default: float, minimum: float) -> float:
    value = float(os.getenv(key, str(default)))
    if not math.isfinite(value) or value < minimum:
        raise ValueError(f"{key} must be a finite number >= {minimum}")
    return value


class InferenceGate:
    def __init__(self, limit: int, wait_timeout: float):
        if limit < 1 or wait_timeout <= 0:
            raise ValueError("Invalid model capacity")
        self.limit = limit
        self.wait_timeout = wait_timeout
        self.condition = Condition()
        self.active = 0
        self.waiting_queries = 0

    @contextmanager
    def acquire(self, *, interactive: bool):
        deadline = time.monotonic() + self.wait_timeout
        with self.condition:
            if interactive:
                self.waiting_queries += 1
            try:
                while self.active >= self.limit or (not interactive and self.waiting_queries):
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TransientModelError("模型繁忙，等待推理超时")
                    self.condition.wait(remaining)
                self.active += 1
            finally:
                if interactive:
                    self.waiting_queries -= 1
                    self.condition.notify_all()
        try:
            yield
        finally:
            with self.condition:
                self.active -= 1
                self.condition.notify_all()


class RequestPacer:
    """Limit actual HTTP request starts, including internal embedding batches."""

    def __init__(self, requests_per_second: float):
        self.interval = 1 / requests_per_second if requests_per_second else 0
        self.lock = Lock()
        self.next_request = 0.0

    def wait(self, timeout: float):
        if not self.interval:
            return
        deadline = time.monotonic() + timeout
        if not self.lock.acquire(timeout=timeout):
            raise TransientModelError("模型请求限流，等待超时")
        try:
            delay = self.next_request - time.monotonic()
            if delay > max(0, deadline - time.monotonic()):
                raise TransientModelError("模型请求限流，等待超时")
            if delay > 0:
                time.sleep(delay)
            self.next_request = time.monotonic() + self.interval
        finally:
            self.lock.release()
