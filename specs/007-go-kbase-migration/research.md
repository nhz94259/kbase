# Research

- 当前 KBase 实际为 Python + PostgreSQL v12，应用内队列、模型 RPC 和 Yjs 协同已部署；原 RAGFlow 的 Go 服务及特色能力仍在仓库。
- 原 Go 数据库和 KBase 数据库 schema 不同。直接替换会导致账号、原件、权限、评测及向量丢失，必须保留原数据并完成映射测试。
- 现有算法由 lexical_tokens、BM25、dense、RRF、cross encoder 组成。已有向量以 float32 little endian 保存，模型 RPC 返回 float32；Go 需要稳定候选顺序和并列顺序，保持相同候选数。
- Go 业务沿用 PostgreSQL 事务锁与模型 RPC 认证（避免迁移期并发破坏），实际算法迁移通过真实 20 条基准校验。
- upstream Go 特色模块在 internal/agent、internal/service/graph、internal/ingestion/component/knowledge_compiler、internal/service/memory*.go、internal/syncer、internal/mcp。各自依赖原生 DAO、实体、模型和租户上下文，必须完成适配与独立测试。
- RRF 融合和候选数量保持不变，新增特色能力由显式入口调用。
