"""Cluster-wide model admission and request pacing using the shared database."""

from contextlib import contextmanager
from threading import Event, Thread
import time

from ..algorithms.providers.capacity import TransientModelError
from ..core.common import new_id


def server_time(conn) -> float:
    return float(conn.execute("SELECT EXTRACT(EPOCH FROM clock_timestamp())").fetchone()[0])


class DistributedGate:
    def __init__(self, db, kind: str, limit: int, timeout: float, lease: float = 30):
        if limit < 1 or min(timeout, lease) <= 0:
            raise ValueError("Invalid distributed model capacity")
        self.db, self.kind, self.limit, self.timeout, self.lease = db, kind, limit, timeout, lease

    def _heartbeat(self, permit, done, lost):
        while not done.wait(self.lease / 3):
            try:
                with self.db.transaction(write=True) as conn:
                    clock = server_time(conn)
                    changed = conn.execute(
                        "UPDATE model_permits SET expires_at=? WHERE id=? AND expires_at>?",
                        (clock + self.lease, permit, clock),
                    ).rowcount
                if not changed:
                    lost.set()
                    return
            except Exception:
                lost.set()
                return

    @contextmanager
    def acquire(self, *, interactive: bool):
        permit = new_id()
        start = time.monotonic()
        with self.db.transaction(write=True) as conn:
            clock = server_time(conn)
            conn.execute("INSERT INTO model_waiters(id,kind,priority,created_at,expires_at) VALUES(?,?,?,?,?)", (permit, self.kind, int(interactive), clock, clock + self.timeout + 1))
        granted = False
        try:
            while time.monotonic() - start < self.timeout:
                with self.db.transaction(write=True) as conn:
                    clock = server_time(conn)
                    conn.execute("DELETE FROM model_waiters WHERE kind=? AND expires_at<=?", (self.kind, clock))
                    conn.execute("DELETE FROM model_permits WHERE kind=? AND expires_at<=?", (self.kind, clock))
                    active = conn.execute("SELECT COUNT(*) FROM model_permits WHERE kind=?", (self.kind,)).fetchone()[0]
                    free = max(0, self.limit - active)
                    if free:
                        eligible = conn.execute(
                            "SELECT id FROM model_waiters WHERE kind=? ORDER BY priority DESC,created_at,id LIMIT ?",
                            (self.kind, free),
                        ).fetchall()
                        if permit in {row[0] for row in eligible}:
                            conn.execute("DELETE FROM model_waiters WHERE id=?", (permit,))
                            conn.execute("INSERT INTO model_permits(id,kind,expires_at) VALUES(?,?,?)", (permit, self.kind, clock + self.lease))
                            granted = True
                if granted:
                    break
                time.sleep(0.04)
            if not granted:
                raise TransientModelError("集群模型容量繁忙，等待超时")
            done, lost = Event(), Event()
            heartbeat = Thread(target=self._heartbeat, args=(permit, done, lost), daemon=True)
            heartbeat.start()
            try:
                yield
                with self.db.transaction() as conn:
                    valid = conn.execute("SELECT 1 FROM model_permits WHERE id=? AND expires_at>?", (permit, server_time(conn))).fetchone()
                if lost.is_set() or not valid:
                    raise TransientModelError("模型许可已失效，请重试")
            finally:
                done.set()
                heartbeat.join()
        finally:
            with self.db.transaction(write=True) as conn:
                conn.execute("DELETE FROM model_waiters WHERE id=?", (permit,))
                conn.execute("DELETE FROM model_permits WHERE id=?", (permit,))


class DistributedPacer:
    def __init__(self, db, kind, rate):
        self.db, self.kind, self.rate = db, kind, rate

    def wait(self, timeout):
        if not self.rate:
            return
        with self.db.transaction(write=True) as conn:
            clock = server_time(conn)
            row = conn.execute("SELECT next_at FROM model_pace WHERE kind=?", (self.kind,)).fetchone()
            delay = max(0, float(row[0]) - clock) if row else 0
            if delay > timeout:
                raise TransientModelError("集群模型请求限流，等待超时")
            conn.execute(
                """INSERT INTO model_pace(kind,next_at) VALUES(?,?)
                   ON CONFLICT(kind) DO UPDATE SET next_at=excluded.next_at""",
                (self.kind, clock + delay + 1 / self.rate),
            )
        if delay:
            time.sleep(delay)
