# Data Model

- Document.ingestion_stage (parse/embed) 与现有 revision、lease_token、lease_until、retry_count 组合。
- ParsedDocument.document_id (FK), revision (integer), chunks_json (text), images_json (text)；一次解析完整结果、图像共享路径。
- ModelWaiter.id, kind, priority, created_at, expires_at；ModelPermit.id, kind, expires_at；ModelPace.kind, next_at。
- CollaborationEvent.id, document_id, peer_id, data, created_at；CollaborationPresence.document_id, peer_id, user_id, name, selection, expires_at。
- 所有既有实体、向量 BLOB/BYTEA、ID 与已发布修订均继承。
