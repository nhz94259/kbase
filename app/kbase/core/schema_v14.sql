CREATE TABLE document_revisions (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    mime_type TEXT NOT NULL,
    source_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    authored INTEGER NOT NULL CHECK (authored IN (0,1)),
    updated_at TEXT,
    operator_name TEXT,
    update_source TEXT NOT NULL,
    published BOOLEAN NOT NULL DEFAULT FALSE,
    label TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (document_id, revision)
);

-- Existing documents have exactly one provable snapshot. Older source files
-- do not have a reliable association with a document revision.
INSERT INTO document_revisions(
    document_id,revision,name,size,mime_type,source_path,sha256,authored,
    updated_at,operator_name,update_source,published
)
SELECT d.id,d.revision,d.name,d.size,d.mime_type,d.source_path,d.sha256,d.authored,
    d.content_updated_at,u.nickname,d.content_update_source,
    COALESCE(d.published_revision=d.revision,FALSE)
FROM documents d LEFT JOIN users u ON u.id=d.content_updated_by;

CREATE FUNCTION capture_document_revision() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.revision IS DISTINCT FROM OLD.revision THEN
        INSERT INTO document_revisions(
            document_id,revision,name,size,mime_type,source_path,sha256,authored,
            updated_at,operator_name,update_source,published
        )
        VALUES (
            NEW.id,NEW.revision,NEW.name,NEW.size,NEW.mime_type,NEW.source_path,
            NEW.sha256,NEW.authored,NEW.content_updated_at,
            (SELECT nickname FROM users WHERE id=NEW.content_updated_by),
            NEW.content_update_source,COALESCE(NEW.published_revision=NEW.revision,FALSE)
        );
    END IF;
    IF NEW.published_revision IS NOT NULL THEN
        UPDATE document_revisions SET published=TRUE
        WHERE document_id=NEW.id AND revision=NEW.published_revision AND NOT published;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER document_revision_snapshot
AFTER INSERT OR UPDATE OF revision,published_revision ON documents
FOR EACH ROW EXECUTE FUNCTION capture_document_revision();
