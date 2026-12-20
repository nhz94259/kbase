// Package features owns team-scoped KBase integrations with native RAGFlow modules.
package features

import (
	"context"
	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/core"
)

// Initialize applies the Go feature store migration independently of the
// unchanged v12 document schema. The Go application and its replicas share it.
func Initialize(ctx context.Context, app *core.App) error {
	return app.Tx(ctx, true, func(tx pgx.Tx) error {
		stmts := []string{
			"CREATE TABLE IF NOT EXISTS kbase_go_feature_schema (version INTEGER PRIMARY KEY)",
			`CREATE TABLE IF NOT EXISTS kbase_go_artifacts (
			 id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
			 library_id TEXT REFERENCES libraries(id) ON DELETE CASCADE,
			 document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
			 revision INTEGER, kind TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id),
			 payload TEXT NOT NULL, created_at TEXT NOT NULL)`,
			"CREATE INDEX IF NOT EXISTS kbase_go_artifacts_team ON kbase_go_artifacts(team_id,kind,created_at)",
			`CREATE TABLE IF NOT EXISTS kbase_go_sources (
			 id TEXT PRIMARY KEY,team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
			 library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
			 name TEXT NOT NULL,url TEXT NOT NULL,kind TEXT NOT NULL,
			 owner_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
			 last_sync TEXT, UNIQUE(library_id,url))`,
			`CREATE TABLE IF NOT EXISTS kbase_go_source_documents (
			 source_id TEXT NOT NULL REFERENCES kbase_go_sources(id) ON DELETE CASCADE,
			 remote_id TEXT NOT NULL,document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
			 PRIMARY KEY(source_id,remote_id))`,
			"INSERT INTO kbase_go_feature_schema(version) VALUES(1) ON CONFLICT DO NOTHING",
			"ALTER TABLE kbase_go_sources ADD COLUMN IF NOT EXISTS config TEXT NOT NULL DEFAULT ''",
			"ALTER TABLE kbase_go_sources ADD COLUMN IF NOT EXISTS interval_seconds INTEGER NOT NULL DEFAULT 0",
			"ALTER TABLE kbase_go_sources ADD COLUMN IF NOT EXISTS next_sync DOUBLE PRECISION NOT NULL DEFAULT 0",
			"ALTER TABLE kbase_go_sources ADD COLUMN IF NOT EXISTS lease_id TEXT",
			"ALTER TABLE kbase_go_sources ADD COLUMN IF NOT EXISTS lease_until DOUBLE PRECISION",
			`CREATE TABLE IF NOT EXISTS kbase_go_source_runs (
			 id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES kbase_go_sources(id) ON DELETE CASCADE,
			 started_at TEXT NOT NULL,finished_at TEXT,status TEXT NOT NULL,
			 created INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL DEFAULT 0,
			 unchanged INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,message TEXT NOT NULL DEFAULT '')`,
			"CREATE INDEX IF NOT EXISTS kbase_go_source_runs_lookup ON kbase_go_source_runs(source_id,started_at)",
			"CREATE INDEX IF NOT EXISTS kbase_go_sources_due ON kbase_go_sources(next_sync) WHERE interval_seconds>0",
			"INSERT INTO kbase_go_feature_schema(version) VALUES(2) ON CONFLICT DO NOTHING",
		}
		for _, stmt := range stmts {
			if _, err := tx.Exec(ctx, stmt); err != nil {
				return err
			}
		}
		return nil
	})
}
