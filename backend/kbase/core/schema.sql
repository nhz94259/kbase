-- PostgreSQL KBase schema v12 (existing data contract).
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    account TEXT NOT NULL UNIQUE,
    nickname TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
);
CREATE TABLE members (
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner','admin','normal','reader')),
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
    PRIMARY KEY (team_id,user_id)
);
CREATE INDEX members_user ON members(user_id);
CREATE TABLE libraries (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(team_id,name)
);
CREATE INDEX libraries_team ON libraries(team_id);
CREATE TABLE document_groups (
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(library_id, path)
);
CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    parent_path TEXT NOT NULL DEFAULT '',
    size INTEGER NOT NULL CHECK(size >= 0),
    mime_type TEXT NOT NULL DEFAULT '',
    source_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    ingestion_status TEXT NOT NULL DEFAULT 'UNSTART'
      CHECK (ingestion_status IN ('UNSTART','CREATED','SCHEDULED','RUNNING','STOPPING','COMPLETED','FAILED','STOPPED')),
    progress DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 1),
    progress_msg TEXT NOT NULL DEFAULT '',
    chunk_count INTEGER NOT NULL DEFAULT 0,
    image_count INTEGER NOT NULL DEFAULT 0,
    authored INTEGER NOT NULL DEFAULT 0 CHECK(authored IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(library_id,parent_path,name)
);
CREATE INDEX documents_library ON documents(library_id);
CREATE INDEX documents_queue ON documents(ingestion_status, updated_at);
CREATE TABLE chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    content TEXT NOT NULL,
    page INTEGER,
    positions TEXT NOT NULL DEFAULT '[]',
    image_refs TEXT NOT NULL DEFAULT '[]',
    embedding BYTEA NOT NULL,
    embedding_dim INTEGER NOT NULL,
    embedding_model TEXT NOT NULL,
    UNIQUE(document_id,ordinal)
);
CREATE INDEX chunks_document ON chunks(document_id);
CREATE TABLE images (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    page INTEGER,
    caption TEXT NOT NULL DEFAULT '',
    positions TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX images_document ON images(document_id);
CREATE TABLE evaluations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    query TEXT NOT NULL,
    dataset_ids TEXT NOT NULL,
    libraries TEXT NOT NULL,
    results TEXT NOT NULL,
    saved INTEGER NOT NULL DEFAULT 0 CHECK(saved IN (0,1)),
    created_at TEXT NOT NULL
);
CREATE INDEX evaluations_history ON evaluations(user_id,team_id,saved,created_at);
CREATE TABLE directory_order (
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK(position >= 0),
    PRIMARY KEY(library_id, node_id)
);
CREATE TABLE library_members (
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('admin','normal','reader')),
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text),
    PRIMARY KEY(library_id, user_id)
);
CREATE INDEX library_members_user ON library_members(user_id);
CREATE TABLE document_collaboration (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    state BYTEA NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE document_comments (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX document_comments_document ON document_comments(document_id, created_at, id);
CREATE TABLE document_likes (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(document_id,user_id)
);
CREATE TABLE library_tokens (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_hint TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT
);
CREATE INDEX library_tokens_library ON library_tokens(library_id, created_at);
ALTER TABLE documents ADD COLUMN queue_priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN queued_at DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN retry_at DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN lease_token TEXT;
ALTER TABLE documents ADD COLUMN lease_until DOUBLE PRECISION;
ALTER TABLE documents ADD COLUMN published_revision INTEGER;
ALTER TABLE documents ADD COLUMN published_name TEXT;
UPDATE documents SET published_revision=revision,published_name=name WHERE chunk_count>0;
CREATE TABLE embedding_checkpoints (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, model TEXT NOT NULL, ordinal INTEGER NOT NULL,
        content_hash TEXT NOT NULL, vector BYTEA NOT NULL, dimension INTEGER NOT NULL,
        PRIMARY KEY(document_id,revision,model,ordinal)
    );
CREATE INDEX documents_index_queue ON documents(ingestion_status,retry_at,queue_priority,queued_at);
ALTER TABLE documents ADD COLUMN index_target_model TEXT;
UPDATE documents SET index_target_model=(SELECT embedding_model FROM chunks WHERE document_id=documents.id LIMIT 1);
ALTER TABLE documents ADD COLUMN ingestion_stage TEXT NOT NULL DEFAULT 'parse' CHECK(ingestion_stage IN ('parse','embed'));
CREATE TABLE parsed_documents (
        document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, chunks_json TEXT NOT NULL, images_json TEXT NOT NULL
    );
CREATE TABLE model_waiters (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, priority INTEGER NOT NULL,
        created_at DOUBLE PRECISION NOT NULL, expires_at DOUBLE PRECISION NOT NULL
    );
CREATE INDEX model_waiters_kind ON model_waiters(kind, priority, created_at);
CREATE TABLE model_permits (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, expires_at DOUBLE PRECISION NOT NULL
    );
CREATE INDEX model_permits_kind ON model_permits(kind,expires_at);
CREATE TABLE model_pace (kind TEXT PRIMARY KEY, next_at DOUBLE PRECISION NOT NULL);
CREATE TABLE collaboration_events (
        id BIGSERIAL PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        peer_id TEXT NOT NULL, data TEXT NOT NULL, created_at DOUBLE PRECISION NOT NULL
    );
CREATE INDEX collaboration_events_document ON collaboration_events(document_id,id);
CREATE TABLE collaboration_presence (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        peer_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL, selection TEXT, expires_at DOUBLE PRECISION NOT NULL, last_event_id BIGINT NOT NULL DEFAULT 0
    );
CREATE INDEX collaboration_presence_document ON collaboration_presence(document_id,expires_at);
CREATE UNIQUE INDEX users_account_normalized ON users(lower(account));
