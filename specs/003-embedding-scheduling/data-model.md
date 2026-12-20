# Data Model

- Document.queue_priority (integer), queued_at (epoch seconds), retry_at (epoch seconds), retry_count (nonnegative integer), lease_token (nullable unique claim ID), lease_until (nullable epoch seconds). SCHEDULED/ RUNNING / COMPLETED / FAILED 均沿用已有状态；SCHEDULED + retry_at 为延迟重试。
- Document.index_target_model (nullable text): 最近领取或计划重建的模型身份，区分模型变更及已耗尽重试的旧任务。
- Document.published_revision (nullable nonnegative source revision), published_name (nullable text)：最近成功发布的索引快照，已有 COMPLETED 文档迁移填充，空正文清除；模型由 chunks.embedding_model 标识。
- EmbeddingCheckpoint.document_id (FK cascade), revision (integer), model (text), ordinal (integer), content_hash (SHA-256 hex), vector (float32 bytes), dimension (positive integer)；主键 document_id/revision/model/ordinal；每批持久化，发布或修订更新后删除。
