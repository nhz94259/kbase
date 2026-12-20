# KBase

面向多团队的知识管理和召回平台，基于 RAGFlow 的开源 Go 组件开发。支持知识库权限、文档导入与协作、混合召回、重排序、在线评测、知识编译与图谱、Agent、Memory、数据源同步和 MCP。

## 项目结构

- `cmd/kbase_server` — Go 应用入口。
- `backend/kbase` — 业务模块与检索算法。
- `backend/knowledge_workspace` — 独立 Embedding、Rerank 模型服务，以及一次性历史数据迁移工具。
- `backend/deploy` — PostgreSQL、模型服务、Go 应用和网关的部署配置。
- `internal` — KBase 依赖的 RAGFlow Go 解析、编译、工作流、连接器等组件。
- `web` — React + TypeScript 工作台。
- `docs/kbase` — 产品架构和开发文档。

## 本地运行

```bash
bash build.sh --kbase
(cd web && npm install && npm run build:workspace)
# 按 docs/kbase/go-migration.md 配置 PostgreSQL、模型地址和内部凭据
bin/kbase_server -listen 127.0.0.1:9380 -workers 1
```

访问 <http://127.0.0.1:9380/knowledge-workspace>。

## 文档

- [架构](docs/kbase/architecture.md)
- [开发及启动](docs/kbase/development.md)
- [分布式部署](docs/kbase/distributed-deployment.md)
- [通用 Query API](docs/kbase/query-api.md)
- [模型 Provider 接口](docs/kbase/model-providers.md)
- [Go 迁移及回归基线](docs/kbase/go-migration.md)

## 许可

本项目包含 [RAGFlow](https://github.com/infiniflow/ragflow) 的 Apache 2.0 开源代码，保留原始版权声明，详见 [LICENSE](LICENSE)。
