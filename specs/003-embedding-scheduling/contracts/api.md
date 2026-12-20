# API Contracts

- POST /api/v1/datasets/{library_id}/documents — 现有 multipart，新增 replace_existing=true（仅导入文件且没有协同草稿）；上传自动调度，重复内容返回原文档。
- POST /api/v1/datasets/{library_id}/documents/parse — 现有指定文档调度/失败重试，幂等。
- POST /api/v1/datasets/{library_id}/documents/reindex — 编辑权限；全库非空文件调度，返回 scheduled_count。
- GET /api/v1/datasets/{library_id}/indexing — 阅读权限；queued、running、retrying、failed、indexed、total、oldest_wait_seconds。
- 文档列表新增 published_revision、index_target_model、retry_count、retry_at，保留原状态和进度。
- 外部 Query / 在线评测返回同一已发布索引；模型不匹配返回 409，Token 权限保持原范围。
