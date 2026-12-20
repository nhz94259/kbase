# KBase Go 业务服务

规格、计划、任务与验收在 [007 Go 迁移](../../specs/007-go-kbase-migration/spec.md)。Go 入口为 `cmd/kbase_server/main.go`。业务模块位于 `backend/kbase/`，使用当前 PostgreSQL v12 数据结构及共享文件目录，新增团队特色能力表使用独立 schema 迁移。

```text
backend/kbase/
  core/             PostgreSQL 事务、账号会话和团队权限
  access/           团队、知识库、成员、API Token
  documents/        目录、文件、正文和评论
  collaboration/    WebSocket、Yjs、跨副本事件和在线光标
  ingestion/        原生解析、队列、租约、向量检查点与发布
  algorithms/       BM25、稠密召回、RRF、独立模型 RPC
  search/           通用 Query
  evaluation/       在线评测
  features/
    chat/           OpenAI 兼容对话模型接口
    compile/        原生 RAGFlow 知识编译、图谱、树、Wiki
    agent/          RAGFlow Harness 工作流、节点编排与知识问答
    memory/         团队记忆管理、事实提取、语义检索
    sources/        RAGFlow 连接器注册表、定时同步及历史
    mcp/            RAGFlow MCP Streamable HTTP
```

开发验收使用已迁移的隔离 PostgreSQL 库和对应文件目录。业务服务仅调用原有独立 Embedding/Rerank HTTP 服务，对话能力可配置独立 OpenAI 兼容接口。团队身份和库级权限由数据库校验。Agent、Memory 与编译产物使用独立团队存储。同步来源的文档由原索引队列增量发布，普通 Query 继续使用已有召回与重排链路。

## 本地启动

```bash
bash build.sh --kbase
cd web && npm run build:workspace
cd ..
# 通过私有环境注入 WORKSPACE_DATABASE_URL、WORKSPACE_DATA_DIR、
# WORKSPACE_INTERNAL_TOKEN、WORKSPACE_EMBEDDING_SERVICE_URL、
# WORKSPACE_RERANK_SERVICE_URL、WORKSPACE_CHAT_URL、WORKSPACE_CHAT_MODEL。
bin/kbase_server -listen 127.0.0.1:9477 -workers 1
```

对新的空 PostgreSQL 数据库可先用 `-init-admin`，通过环境变量提供 `WORKSPACE_ADMIN_ACCOUNT`、`WORKSPACE_ADMIN_NICKNAME`、`WORKSPACE_ADMIN_PASSWORD`。既有数据库的账号不需要重置。工作台路径为 `/knowledge-workspace`，MCP 路径为 `/mcp`，MCP 使用单库 API Token。

Compose 默认使用 Go 应用镜像，Embedding/Rerank 仍独立部署。镜像目标为根 Dockerfile 的 `kbase-production`。Apple Silicon 本机构建设置 `KBASE_TARGETARCH=arm64`。数据源配置使用 `RAGFLOW_CONNECTOR_KEY`（32 字节 Base64 密钥）；未配置时从当前内部服务 Token 派生稳定密钥。生产环境需保留该密钥，确保已保存的数据源可恢复。本地模型验收使用 [Qwen2.5-1.5B-Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) 与 llama.cpp，模型文件属于本地缓存。

## 验收与切换

本地正式入口已切换至两份 Go 应用容器，保持原 9380 工作台地址。参见 [最终验收](../../specs/007-go-kbase-migration/acceptance-final.md)。

```bash
bash build.sh --test ./backend/kbase/...
# 仅对隔离验收环境：
KBASE_GO_TEST_BASE_URL=http://127.0.0.1:9477 KBASE_GO_TEST_PASSWORD=... \
  bash build.sh --test-integration-go ./backend/kbase/tests
```

`backend/benchmarks/run_matrix.py --go-binary bin/kbase_server` 支持复用 006 压测矩阵，其余参数不变。正式服务切换之前完成所有既有 API、模型真实质量、文档图片定位、协同、功能隔离和多副本压测门槛。生产数据库和文件需保存可回滚快照。
