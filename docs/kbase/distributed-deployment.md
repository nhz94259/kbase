# KBase 分布式部署

| 服务 | 运行入口 | 共享依赖 |
|---|---|---|
| Go 应用 | `bin/kbase_server -workers 1` | PostgreSQL 16 + pgvector、共享文件卷、模型 RPC |
| Embedding | `knowledge_workspace.services.model_api:create_from_env --factory` | PostgreSQL、向量模型 |
| Rerank | 同一模型服务入口，role 为 rerank | PostgreSQL、排序模型 |
| Chat | OpenAI 兼容 API | 可独立本地或远程部署 |
| Gateway | Nginx | HTTP/WS 应用服务发现 |

应用持久队列负责解析、向量化和原子发布。PostgreSQL 提供跨副本租约、检查点、内容、协同消息和模型容量许可。外部 API 使用单库 Token，应用与模型 RPC 使用内部服务 Token。计算阶段在数据库事务之外执行。

## 向量扩展及既有数据库升级

Compose 使用 `pgvector/pgvector:0.8.1-pg16`。pgvector 在同一 PostgreSQL 数据库中运行，应用启动事务自动创建扩展和执行 v15 迁移。托管数据库应由管理员事先安装并启用 `CREATE EXTENSION vector`。对既有 PostgreSQL 16 服务，先备份数据库与文件卷，在隔离数据库验证迁移和召回；若从 Alpine 基础镜像切到 pgvector 镜像，使用逻辑 `pg_dump` / `pg_restore` 迁移至新数据卷，以避免运行环境变化带来的物理数据和排序规则问题。新版本将历史 BYTEA 向量转换为原生 vector，无需重新向量化。

模型服务继续使用同一数据库及其容量许可表，支持 v15。

## Docker Compose

```bash
# Apple Silicon 使用 arm64，Linux x86_64 使用 amd64（默认）。
export KBASE_TARGETARCH=arm64
# 设置 POSTGRES_PASSWORD、WORKSPACE_INTERNAL_TOKEN，按需要配置模型及 Chat 地址。
docker compose -f app/deploy/compose.yaml build
docker compose -f app/deploy/compose.yaml up -d postgres embedding-model rerank-model
# 全新数据库首次安装时通过 WORKSPACE_ADMIN_* 环境变量创建管理员。
docker compose -f app/deploy/compose.yaml run --rm -e WORKSPACE_ADMIN_ACCOUNT -e WORKSPACE_ADMIN_NICKNAME -e WORKSPACE_ADMIN_PASSWORD app -init-admin
docker compose -f app/deploy/compose.yaml up -d --scale app=2 --scale embedding-model=1 --scale rerank-model=1
```

应用镜像使用根 Dockerfile 的 `kbase-production` 目标，模型镜像使用 `app/deploy/Dockerfile`。访问 [KBase](http://127.0.0.1:9380/knowledge-workspace)。已部署库不需要重新初始化账号。数据源配置依赖稳定加密密钥 `RAGFLOW_CONNECTOR_KEY`，可用环境变量指定。

运行前备份数据库与文件卷，保留并验证已有索引。历史 SQLite 数据通过持久迁移工具导入空 PostgreSQL，保留文件字节、向量、文档 ID 与评测记录。参见 [Go 迁移和回归验收](go-migration.md)。
