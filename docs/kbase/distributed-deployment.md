# KBase 分布式部署

## 角色与扩容

| 服务 | 运行入口 | 共享依赖 |
|---|---|---|
| KBase 应用 | WORKSPACE_SERVICE_ROLE=app，knowledge_workspace.app:app | PostgreSQL、共享文件卷、两个模型 RPC 地址 |
| Embedding model | WORKSPACE_MODEL_ROLE=embedding，knowledge_workspace.services.model_api:create_from_env --factory | PostgreSQL、独立模型 Provider |
| Rerank model | WORKSPACE_MODEL_ROLE=rerank，knowledge_workspace.services.model_api:create_from_env --factory | PostgreSQL、独立模型 Provider |
| Gateway | Nginx | HTTP/WS 服务发现 |

应用内的解析线程池、Embedding 线程池、在线 Query 和协同 WebSocket 在每个副本运行。计算阶段在事务外执行。PostgreSQL 提供跨进程任务租约、阶段交接、向量检查点、共享索引、协同消息和模型容量许可。每种模型可独立配置服务 URL、模型名、并发、速率。模型 RPC 要求 `WORKSPACE_INTERNAL_TOKEN`，外部知识库 Token 与成员登录会话不能调用内部模型接口。Nginx 拦截 /internal/，保留原有公开 API 路径。通过 Docker DNS 发现应用副本，2 秒连接超时后可切换可用上游。

当前发布索引仍使用原 float32 向量格式及 NumPy 精确检索，迁移不重新向量化。新索引完整后原子发布。元数据写事务使用短 PostgreSQL advisory lock 维持原有一致性语义，后续可按实际负载优化数据库写协调与索引检索引擎。

## Docker Compose

在仓库根目录构建 workspace UI（已有生成的 dist-workspace 可直接使用）。

```bash
cd web
npm install
npm run build:workspace
cd ..
```

通过环境变量注入 `POSTGRES_PASSWORD`（推荐十六进制随机值）和独立随机 `WORKSPACE_INTERNAL_TOKEN`。可选 `WORKSPACE_EMBEDDING_URL`、`WORKSPACE_RERANK_URL` 及对应 API Key 连接外部模型。凭据保存在本机私有环境文件或生产 Secret 管理中。

```bash
docker compose -f backend/deploy/compose.yaml up -d --build --scale app=2 --remove-orphans
docker compose -f backend/deploy/compose.yaml ps
docker compose -f backend/deploy/compose.yaml up -d --scale app=3
docker compose -f backend/deploy/compose.yaml up -d --scale app=3 --scale embedding-model=2 --scale rerank-model=2
```

访问 http://127.0.0.1:9380/knowledge-workspace。全新空库初始化账号：

```bash
docker compose -f backend/deploy/compose.yaml run --rm app python -m knowledge_workspace.bootstrap --account admin --name 管理员
```

所有应用实例必须使用同一个 PostgreSQL 数据库、同一份文件存储和一致的模型身份、服务 Token、容量配置。模型缓存可分别挂载。

每个应用副本默认启动 1 个解析线程和 1 个向量化线程，并可通过 `WORKSPACE_PARSE_WORKERS`、`WORKSPACE_EMBED_WORKERS` 分别扩展。模型服务的全局并发及优先级仍由 PostgreSQL 控制。应用副本退出后，过期任务由其他副本领取并按原检查点恢复。扩容操作保留 PostgreSQL 和文件卷，升级旧 Compose 工程时 `--remove-orphans` 清理已合并的旧业务容器。

## 多主机运行

Compose 示例用于单主机多容器。在多主机或 Kubernetes 等环境，为应用副本挂载相同 RWX 文件卷（NFS/共享持久存储），将 `WORKSPACE_DATABASE_URL` 指向共享 PostgreSQL 主库或高可用地址。通过服务发现或负载均衡分配应用、Embedding 模型及 Rerank 模型流量。每个应用副本同时处理公开业务请求与持久队列任务。部署生产入口时采用 HTTPS 和私有服务网络，模型 RPC 地址仅供内部访问。

数据库、共享存储的高可用、备份和灾难恢复由生产基础设施负责。本阶段使用单主机多应用进程和真实 PostgreSQL 测试。多主机网络、生产负载、数据库和共享存储的高可用故障转移需在目标环境压测。

## 从 SQLite 迁移

1. 暂停旧应用写入，备份 SQLite（包含 SQLite WAL 中已提交数据的快照）、files 和 images。
2. 准备空 PostgreSQL 数据库；保持旧文件目录在所有新服务可读写的共享卷上。若新挂载不同，先复制 files 和 images，保留原相对路径。
3. 设置 `WORKSPACE_DATABASE_URL`，执行：

```bash
PYTHONPATH=backend backend/.venv/bin/python -m knowledge_workspace.core.migrate --source /path/to/snapshot.sqlite3 --data-dir /path/to/shared-root
```

迁移命令校验目标业务表为空，在单事务按依赖次序导入账号、会话、成员、权限、文档、索引、图片引用、Token、历史记录和检查点。旧 RUNNING 任务恢复等待。原 SQLite 快照及文件保留。验证文档、向量字节、已保存的评测数和原文可读，再将 Gateway 切到新服务。

## 验证

```bash
cd backend
WORKSPACE_MODEL_LOCAL_ONLY=1 WORKSPACE_RUN_MODEL_TESTS=1 WORKSPACE_TEST_DATABASE_URL="<测试 PostgreSQL DSN>" .venv/bin/python -m pytest -q
```

测试在 PostgreSQL 创建并清理独立随机数据库，需要 CREATE DATABASE 权限。验收覆盖应用副本、跨实例协作、解析及向量化队列、模型容量、公开 Query 在真实模型服务上的 20 条固定售后问题回归。

详见 [本阶段验收报告](../../specs/005-unified-application-service/acceptance.md)。
