ALTER TABLE documents
    ADD COLUMN content_updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN content_updated_at TEXT,
    ADD COLUMN content_update_source TEXT NOT NULL DEFAULT '' CHECK (content_update_source IN ('', 'user', 'source_sync'));
