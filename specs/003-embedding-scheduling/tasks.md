# Tasks

## Setup
- [x] T001 完成 spec.md、plan.md、data-model.md、contracts/api.md 和检查清单。

## Foundational
- [x] T002 在 backend/knowledge_workspace/core/database.py 增加 Document.queue_priority、queued_at、retry_at、retry_count、lease_token、lease_until、published_revision、published_name、index_target_model 与 EmbeddingCheckpoint（data-model.md）。

## User Story 1 — 并发与上传
- [x] T003 [US1] 在 backend/knowledge_workspace/algorithms/providers/capacity.py 实现容量与在线查询优先，并接入 model_service.py/runtime.py。
- [x] T004 [US1] 在 backend/knowledge_workspace/ingestion/queue.py 与 worker.py 实现自动调度、并发领取、心跳及过期恢复。
- [x] T005 [US1] 在 backend/knowledge_workspace/documents/files.py 接入持久自动上传队列并取消前端重复调度。
- [x] T006 [US1] 在 backend/tests/test_embedding_scheduling.py 测试容量、55 篇批量排队、优先级和重复上传。

## User Story 2 — 故障恢复和可观测性
- [x] T007 [US2] 在 backend/knowledge_workspace/ingestion/worker.py 与 queue.py 实现故障分类、退避重试、批次检查点及恢复。
- [x] T008 [US2] 在 backend/knowledge_workspace/documents/files.py 实现权限内队列统计。
- [x] T009 [US2] 在 backend/tests/test_embedding_scheduling.py 测试故障、重试、检查点、租约和角色。

## User Story 3 — 文档版本与索引
- [x] T010 [US3] 在 backend/knowledge_workspace/documents/{content,files,repository}.py 与 search/repository.py 实现更新、替换、原子发布及全库重建。
- [x] T011 [US3] 在 web/src/pages/knowledge-workspace/{documents,ingestion}/ 接入队列状态、重建及明确文件替换。
- [x] T012 [US3] 在 backend/tests/test_embedding_scheduling.py 测试版本切换、空正文、替换及模型迁移。

## Acceptance
- [x] T013 执行 backend 全量测试、20 条真实模型召回回归及本地服务验证，写出 acceptance.md。
- [x] T014 更新 docs/kbase/embedding-jobs.md 与项目入口说明。
