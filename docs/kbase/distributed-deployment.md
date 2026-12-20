# KBase 分布式部署

| 服务 | 运行入口 | 共享依赖 |
|---|---|---|
| Go 应用 | `bin/kbase_server -workers 1` | PostgreSQL、共享文件卷、模型 RPC |
| Embedding | `knowledge_workspace.services.model_api:create_from_env --factory` | PostgreSQL、向量模型 |
| Rerank | 同一模型服务入口，role 为 rerank | PostgreSQL、排序模型 |
| Chat | OpenAI 兼容 API | 可独立本地或远程部署 |
| Gateway | Nginx | HTTP/WS 应用服务发现 |

应用持久队列负责解析、向量化和原子发布。PostgreSQL 提供跨副本租约、检查点、内容、协同消息和模型容量许可。外部 API 使用单库 Token，应用与模型 RPC 使用内部服务 Token。计算阶段在数据库事务之外执行。

## Docker Compose

```bash
# Apple Silicon 使用 arm64，Linux x86_64 使用 amd64（默认）。
export KBASE_TARGETARCH=arm64
# 设置 POSTGRES_PASSWORD、WORKSPACE_INTERNAL_TOKEN，按需要配置模型及 Chat 地址。
docker compose -f backend/deploy/compose.yaml build
docker compose -f backend/deploy/compose.yaml up -d postgres embedding-model rerank-model
# 全新数据库首次安装时通过 WORKSPACE_ADMIN_* 环境变量创建管理员。
docker compose -f backend/deploy/compose.yaml run --rm -e WORKSPACE_ADMIN_ACCOUNT -e WORKSPACE_ADMIN_NICKNAME -e WORKSPACE_ADMIN_PASSWORD app -init-admin
docker compose -f backend/deploy/compose.yaml up -d --scale app=2 --scale embedding-model=1 --scale rerank-model=1
```

应用镜像使用根 Dockerfile 的 `kbase-production` 目标，模型镜像使用 `backend/deploy/Dockerfile`。访问 [KBase](http://127.0.0.1:9380/knowledge-workspace)。已部署库不需要重新初始化账号。数据源配置依赖稳定加密密钥 `RAGFLOW_CONNECTOR_KEY`，可用环境变量指定。

运行前备份数据库与文件卷，保留并验证已有索引。历史 SQLite 数据通过持久迁移工具导入空 PostgreSQL，保留文件字节、向量、文档 ID 与评测记录。参见 [Go 迁移和回归验收](go-migration.md)。
