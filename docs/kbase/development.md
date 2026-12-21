# 本地开发启动和验证

按照 [Go 服务运行说明](go-migration.md) 准备独立 PostgreSQL、模型服务与共享文件目录。业务 UI 继续通过 `web/src/routes.workspace.tsx` 打包。

```bash
bash build.sh --kbase
(cd web && npm install && npm run build:workspace)
# 由私有环境配置数据库和独立 Embedding、Rerank 服务地址及内部 Token。
bin/kbase_server -listen 127.0.0.1:9380 -workers 1
```

访问 [KBase](http://127.0.0.1:9380/knowledge-workspace)。首次安装可使用 `-init-admin`，现有 PostgreSQL v12/v13/v14 数据库在服务启动时自动升级至 v15，保留账号、原文、文档修订与索引，将已发布向量的 float32 字节无损转换为 pgvector 原生向量。数据库须先提供 pgvector 扩展；既有历史文档从可确认的修订开始保留。对话能力配置 `WORKSPACE_CHAT_URL`、`WORKSPACE_CHAT_MODEL` 和可选密钥。可通过 `WORKSPACE_CHAT_MAX_TOKENS` 设置生成 Token 上限（默认 2048），通过 `WORKSPACE_CHAT_REASONING_EFFORT` 向支持该参数的模型指定推理深度（默认由模型服务决定）。

```bash
bash build.sh --test ./app/kbase/...
# 对隔离环境执行真实 PostgreSQL、应用 API 与模型回归。
bash build.sh --test-integration-go ./app/kbase/ingestion ./app/kbase/tests
```

历史迁移和固定召回基线由原有规格记录。当前 Python 测试覆盖独立模型服务、分布式容量管理和模型 Provider 合同。Go 回归覆盖应用入口、队列、共享权限、文件和特色能力。详见 [007 验收](../../specs/007-go-kbase-migration/acceptance.md)。
