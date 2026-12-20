# KBase 服务端

Go 应用入口为 `cmd/kbase_server/main.go`，业务实现位于 `backend/kbase/`，管理团队与知识库、文档、协同、索引、检索、Agent、知识编译、Memory、数据源与 MCP。React 前端位于 `web/`。

`backend/knowledge_workspace/services/` 继续承载独立的 Embedding、Rerank 模型服务，调用合同及模型行为沿用现有实现。SQLite 历史数据迁移工具和 Python 模型回归用例用于核验迁移数据与模型行为。模型服务的 Python 数据库模块保存共享限流表及历史迁移所需的模式定义。业务 API 仅由 Go 应用提供。

- [架构与目录](../docs/kbase/architecture.md)
- [Go 启动与验收](../docs/kbase/go-migration.md)
- [模型 Provider 接口](../docs/kbase/model-providers.md)
- [通用 Query API](../docs/kbase/query-api.md)
