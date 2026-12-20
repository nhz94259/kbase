# Tasks

## Setup
- [x] T001 完成独立分布式规格、计划、实体、合约和检查清单。
## Foundational
- [x] T002 在 backend/knowledge_workspace/core/{database,postgres,migrate}.py 实现共享数据库、迁移及真实连接。
## US1
- [x] T003 [US1] 在 backend/knowledge_workspace/ingestion/{queue,worker}.py 持久分段及独立 Worker。
- [x] T004 [US1] 在 backend/tests/test_distributed.py 验证跨进程领取、故障恢复与版本。
## US2
- [x] T005 [US2] 在 backend/knowledge_workspace/services/ 实现独立 API、检索与模型服务。
- [x] T006 [US2] 在 backend/knowledge_workspace/services/model_capacity.py 实现跨实例模型容量及速率。
- [x] T007 [US2] 在 backend/tests/test_distributed.py 验证真实 HTTP、容量、安全与检索。
## US3
- [x] T008 [US3] 在 backend/knowledge_workspace/collaboration/ 实现跨实例协作。
- [x] T009 [US3] 在 backend/deploy/ 提供容器配置与扩容文档。
- [x] T010 [US3] 验证实际 PostgreSQL 与多个进程服务，执行 v11 数据迁移及真实召回。
## Acceptance
- [x] T011 运行全部测试、原有 20 条回归、真实服务验收，记录 acceptance.md 与项目文档。
