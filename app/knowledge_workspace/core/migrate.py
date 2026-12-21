"""Copy a local workspace snapshot into an empty shared PostgreSQL database."""

import argparse
import os
import sqlite3
from pathlib import Path

from .postgres import PostgresDatabase

# Parent tables precede FK children; all identifiers are fixed product schema.
TABLES = (
    "users",
    "sessions",
    "teams",
    "members",
    "libraries",
    "library_members",
    "library_tokens",
    "document_groups",
    "documents",
    "directory_order",
    "chunks",
    "images",
    "evaluations",
    "document_collaboration",
    "document_comments",
    "document_likes",
    "embedding_checkpoints",
    "parsed_documents",
)


def migrate(source_path, target: PostgresDatabase):
    uri = Path(source_path).resolve().as_uri() + "?mode=ro"
    source = sqlite3.connect(uri, uri=True)
    counts = {}
    try:
        source.execute("BEGIN")
        with target.transaction(write=True) as dest:
            if any(dest.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() for table in TABLES):
                raise ValueError("Target workspace must be empty")
            version = dest.execute("SELECT version FROM workspace_schema_version").fetchone()[0]
            existing = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for table in TABLES:
                if table not in existing:
                    continue
                cursor = source.execute(f"SELECT * FROM {table}")
                cols = [column[0] for column in cursor.description]
                values = ["?"] * len(cols)
                vector_column = None
                if table == "chunks" and version >= 15:
                    vector_column = cols.index("embedding")
                    dimension_column = cols.index("embedding_dim")
                    values[vector_column] = "kbase_vector_from_bytes(?,?)"
                sql = f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join(values)})"
                count = 0
                while rows := cursor.fetchmany(500):
                    if vector_column is not None:
                        # Bind the original dimension twice: once for the exact
                        # byte conversion and once for the existing metadata.
                        rows = [
                            row[:vector_column + 1] + (row[dimension_column],) + row[vector_column + 1:]
                            for row in rows
                        ]
                    dest.executemany(sql, rows)
                    count += len(rows)
                counts[table] = count
            # Legacy RUNNING work belongs to the stopped source deployment.
            dest.execute("""UPDATE documents SET ingestion_status='SCHEDULED',lease_token=NULL,lease_until=NULL
                            WHERE ingestion_status='RUNNING'""")
        return counts
    finally:
        source.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--data-dir", required=True, help="Shared RWX files/images root")
    args = parser.parse_args()
    url = os.environ["WORKSPACE_DATABASE_URL"]
    print(migrate(args.source, PostgresDatabase(args.data_dir, url)))


if __name__ == "__main__":
    main()
