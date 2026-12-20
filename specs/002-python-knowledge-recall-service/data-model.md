# Data model

- User.id/email/nickname/password_hash/created_at: unique server ID and unique normalized email;
  password hash never returned.
- Session.token_hash/user_id/expires_at: opaque random session, expiration and revocation.
- Team.id/name/description/owner_id/created_at: created by authenticated user, owner membership fixed.
- Member.team_id/user_id/role: composite key; roles owner/admin/normal/reader.
- Library.id/team_id/name/description/created_at/updated_at: immutable owning team.
- LibraryToken.id/library_id/name/token_hash/token_hint/created_by/created_at/expires_at/revoked_at: library-owned read-only external credential. Only the hash and masked hint persist; expiration and revocation are checked before and after Query inference. The owning library foreign key cascades on deletion.
- DocumentGroup.library_id/path/created_at: unique normalized directory path, including empty and nested groups.
- Document.id/library_id/name/parent_path/size/mime_type/source_path/sha256/ingestion_status/
  progress/progress_msg/chunk_count/image_count/authored/revision/created_at/updated_at: original safe blob path;
  state UNSTART, SCHEDULED, RUNNING, COMPLETED, FAILED; progress in [0,1]. Authored Markdown revisions use immutable source files and optimistic concurrency; imported documents start at revision zero and supported text documents advance the revision upon editing.
- Chunk.id/document_id/ordinal/content/page/positions/image_refs/embedding/embedding_dim/
  embedding_model: actual text, image coordinates, persisted float32 embedding and identity.
- Image.id/document_id/file_path/mime_type/page/caption/positions: actual extracted image resource,
  read through document authorization.
- Evaluation.id/user_id/team_id/query/dataset_ids/libraries/results/saved/created_at: authenticated
  server-derived ranked snapshot, saved records only visible to creator with current scope checks.

- LibraryMember.library_id/user_id/role: composite key for independent knowledge-library permissions (admin/normal/reader). Team owner/admin permissions are inherited; ordinary team member overrides and explicitly shared accounts are evaluated per library.
- DirectoryOrder.library_id/node_id/position: per-library persisted ordering of group path and document ID nodes. Directory movement and sibling order are committed atomically.
- DocumentCollaboration.document_id/state/updated_at: one Yjs-compatible binary CRDT state per authored or supported imported text document, independent of the last published revision. The title and body are shared text; acknowledged edits persist before synchronization. The published revision remains the authorized source for reading, downloading and retrieval.
- DocumentComment.id/document_id/user_id/content/created_at: authenticated document discussion; paginated in creation order. Author or library administrator can delete subject to the effective editor role.
- DocumentLike.document_id/user_id: composite key for an idempotent document reaction, constrained by the document's effective library permission.
