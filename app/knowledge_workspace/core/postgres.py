"""Shared PostgreSQL backend. Business transactions retain SQLite's serialized
write semantics; heavy parsing and inference execute outside the transaction."""

from contextlib import contextmanager
from pathlib import Path
import re
import sqlite3

import psycopg

from . import database as schema

WRITE_LOCK = 72930204122601


class DatabaseRow:
    """Row supporting positional, named, and mapping access."""

    def __init__(self, names, values):
        self.names = names
        self.values = values

    def keys(self):
        return self.names

    def __getitem__(self, key):
        return self.values[key] if isinstance(key, (int, slice)) else self.values[self.names.index(key)]

    def __iter__(self):
        return iter(self.values)

    def __len__(self):
        return len(self.values)


def row_factory(cursor):
    names = tuple(col.name for col in cursor.description or ())
    return lambda values: DatabaseRow(names, values)


class PostgresConnection:
    def __init__(self, connection):
        self.connection = connection

    @staticmethod
    def _sql(sql):
        # All product statements use bound positional placeholders. The only
        # dialect-specific function in business SQL is SQLite's instr.
        return sql.replace("?", "%s").replace("instr(", "strpos(")

    def execute(self, sql, params=()):
        try:
            return self.connection.execute(self._sql(sql), params)
        except psycopg.IntegrityError as exc:
            raise sqlite3.IntegrityError(str(exc)) from exc

    def executemany(self, sql, params):
        cursor = self.connection.cursor()
        try:
            cursor.executemany(self._sql(sql), params)
        except psycopg.IntegrityError as exc:
            raise sqlite3.IntegrityError(str(exc)) from exc
        return cursor


def _ddl(statement):
    statement = statement.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "BIGSERIAL PRIMARY KEY")
    statement = re.sub(r"\bBLOB\b", "BYTEA", statement)
    statement = re.sub(r"\bREAL\b", "DOUBLE PRECISION", statement)
    statement = statement.replace(" COLLATE NOCASE", "").replace("DEFAULT CURRENT_TIMESTAMP", "DEFAULT (CURRENT_TIMESTAMP::text)")
    return statement


class PostgresDatabase(schema.Database):
    def __init__(self, directory: str | Path, url: str):
        self.url = url
        super().__init__(directory)

    def _connect(self):
        return psycopg.connect(self.url, row_factory=row_factory, connect_timeout=10)

    def _initialize(self):
        with self._connect() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (WRITE_LOCK,))
            conn.execute("CREATE TABLE IF NOT EXISTS workspace_schema_version (version INTEGER NOT NULL)")
            row = conn.execute("SELECT version FROM workspace_schema_version").fetchone()
            if row is None:
                statements = [
                    *schema._SCHEMA.split(";"),
                    schema._DIRECTORY_ORDER_SCHEMA,
                    schema._LIBRARY_MEMBERS_SCHEMA,
                    schema._LIBRARY_MEMBERS_INDEX,
                    schema._COLLABORATION_SCHEMA,
                    schema._DISCUSSION_SCHEMA,
                    schema._DISCUSSION_INDEX,
                    schema._REACTION_SCHEMA,
                    schema._LIBRARY_TOKENS_SCHEMA,
                    schema._LIBRARY_TOKENS_INDEX,
                    *schema._INDEXING_UPGRADE,
                    *schema._INDEX_TARGET_UPGRADE,
                    *schema._DISTRIBUTED_UPGRADE,
                ]
                for statement in statements:
                    if statement.strip():
                        conn.execute(_ddl(statement.strip().rstrip(";")))
                conn.execute("CREATE UNIQUE INDEX users_account_normalized ON users(lower(account))")
                conn.execute("INSERT INTO workspace_schema_version(version) VALUES (%s)", (schema._SCHEMA_VERSION,))
            # Go schemas v13-v15 extend documents and published vectors; model admission tables are unchanged.
            # Keep creating v12 for the one-shot SQLite migration; Go owns the PostgreSQL upgrade.
            elif row[0] not in (schema._SCHEMA_VERSION, 13, 14, 15):
                raise RuntimeError(f"Unsupported PostgreSQL workspace schema {row[0]}")

    @contextmanager
    def transaction(self, write: bool = False):
        with self._connect() as connection:
            if write:
                connection.execute("SELECT pg_advisory_xact_lock(%s)", (WRITE_LOCK,))
            else:
                connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            yield PostgresConnection(connection)
