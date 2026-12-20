# 向量化排队及自动更新机制

## 生产任务链路

```mermaid
flowchart TD
    A[上传文件 / 保存文档 / 重建索引] --> B[持久队列 SCHEDULED]
    B --> C[Worker 事务领取及租约]
    C --> D[解析、分块、检查点匹配]
    D --> E[Provider 容量控制和分批向量化]
    E --> F[保存成功批次检查点]
    F --> G[完整索引事务发布 COMPLETED]
    E -->|暂时故障| H[延迟重试 SCHEDULED]
    H --> B
    D -->|永久失败| I[FAILED]
    E -->|重试耗尽| I
    I -->|人工重试| B
    C -->|租约过期| B
    G -->|正式文档新修订| B
```

- **自动排队**。本地文件上传成功即自动创建持久任务，关闭页面后仍由 Worker 执行。同名且内容相同的上传幂等。批量导入可明确勾选「替换同目录同名文件」，替换保留原文档 ID 并递增修订号。在线文档与启用协同草稿的文档继续经编辑器更新。
- **任务领取与恢复**。生产每个应用副本默认各启动 1 个解析和 1 个向量化工作线程，可分别配置池容量。领取使用 PostgreSQL 写事务和独立租约标识（本地使用 SQLite），心跳续期。未过期任务不会被重复领取，过期任务自动恢复，旧租约不能写进度、检查点或发布。文档编辑任务优先于普通上传，普通上传优先于全库重建。
- **模型容量**。Embedding 和 Reranker 分别具有并发上限，在线查询优先获得下一可用 Embedding 机会；远程 HTTP 请求另有速率限制和等待超时。本地模型仍使用线程安全模型锁。生产模式的模型容量、等待优先级及远程请求频率由 PostgreSQL 在模型服务副本间统一协调，每个应用副本内的解析和向量化线程池共享持久队列；本地开发模式仍使用进程内容量控制。
- **自动重试**。HTTP 429、408、5xx、网络传输错误和容量等待超时自动退避。默认最多三次自动重试，基本延迟 2 秒，指数退避上限 120 秒，遵循更长的服务端 Retry-After。一次任务失败不阻塞其他可执行任务。解析错误、无效向量或错误配置进入 FAILED，可手动重试；重启不会反复重置已耗尽的同一模型任务。
- **检查点**。每完成最多 24 个片段，保存修订号、目标模型、片段序号和文本哈希对应的向量。解析结果及图片引用在 PostgreSQL 中持久交接，恢复 Embedding 阶段时重用解析产物，已完成批次不重复请求；新修订可复用相同序号且内容相同的已发布向量。远程适配器继续按模型接口自身的批量上限拆分请求。新修订和成功发布清理旧检查点。
- **索引平滑发布**。新的非空文档修订保存后，仍可召回上一版成功发布的同模型片段及图片。新索引完整后，在同一事务替换旧片段、向量和图片引用。新版本失败时旧索引继续可用，正文清空时立即撤下旧索引。查询推理期间若命中的发布版本已变更，返回 409 要求重新查询。
- **模型变更重建**。启动时自动调度模型身份不一致的旧索引，同名模型权重变化可设置索引版本号。记录最近目标模型，避免同一失败模型每次启动都自动重试。选择的范围含有不兼容向量时返回 409，待全部相关文档重建后恢复；当前部署使用一套活动查询模型，跨模型版本的无停机切换需要同时提供旧、新模型服务及双索引。
- **监控与操作**。知识库「文档管理」显示等待、运行中、等待重试和失败数量，编辑及管理员可以重建全库索引、重试失败文档；只读成员能查看队列。已有评测及外部 Token 查询授权继续生效。

## 配置

在服务启动前设置环境变量，未设置时采用下表默认值。

| 配置 | 默认 | 含义 |
|---|---:|---|
| `WORKSPACE_PARSE_WORKERS` | 1 | 每个应用副本的解析线程数 |
| `WORKSPACE_EMBED_WORKERS` | 1 | 每个应用副本的向量化线程数 |
| `WORKSPACE_INDEX_WORKERS` | 1 | 本地 Worker 数量，生产阶段配置的默认值 |
| `WORKSPACE_INDEX_LEASE_SECONDS` | 60 | 领取租约时间，约每三分之一租期续期 |
| `WORKSPACE_INDEX_MAX_RETRIES` | 3 | 最多自动重试次数 |
| `WORKSPACE_INDEX_RETRY_BASE_SECONDS` | 2 | 初次退避秒数 |
| `WORKSPACE_INDEX_RETRY_MAX_SECONDS` | 120 | 指数退避上限（服务要求更长等待时遵循其要求） |
| `WORKSPACE_EMBEDDING_MAX_CONCURRENCY` | 1 | Embedding 调用并发上限 |
| `WORKSPACE_EMBEDDING_REQUESTS_PER_SECOND` | 0 | 远程请求每秒上限，0 为不额外限制 |
| `WORKSPACE_EMBEDDING_WAIT_TIMEOUT` | 120 | 模型容量及请求节流的等待超时（秒） |
| `WORKSPACE_RERANK_MAX_CONCURRENCY` | 1 | Reranker 调用并发上限 |
| `WORKSPACE_RERANK_REQUESTS_PER_SECOND` | 0 | 远程重排序每秒请求上限 |
| `WORKSPACE_RERANK_WAIT_TIMEOUT` | 120 | 重排序容量等待超时（秒） |
| `WORKSPACE_EMBEDDING_INDEX_VERSION` | 空 | 可选索引模型版本，用于同名模型权重变化的重建 |

配置示例（远程服务允许两个并发、每秒五次请求时）：

```bash
export WORKSPACE_PARSE_WORKERS=2
export WORKSPACE_EMBED_WORKERS=3
export WORKSPACE_EMBEDDING_MAX_CONCURRENCY=2
export WORKSPACE_EMBEDDING_REQUESTS_PER_SECOND=5
```

生产容量需要按实际远程模型配额、文档长度和查询流量压测。默认每个副本各一个阶段线程，全局 Embedding 调用并发为 1。

## 接口

使用已授权成员会话及 `X-Knowledge-Workspace-Team` 请求头。外部库 Token 保留 Query 与图片读取范围。

| 方法 | 路径 | 权限、用途 |
|---|---|---|
| GET | `/api/v1/datasets/{library_id}/indexing` | 阅读权限，返回 queued、running、retrying、failed、indexed、total、oldest_wait_seconds |
| POST | `/api/v1/datasets/{library_id}/documents/reindex` | 编辑权限，调度全库非空文档 |
| POST | `/api/v1/datasets/{library_id}/documents/parse` | 编辑权限，指定 document_ids 调度或重试 |
| POST | `/api/v1/datasets/{library_id}/documents` | 编辑权限，上传并自动调度，`replace_existing=true` 明确替换同名导入原件 |
| GET | `/api/v1/datasets/{library_id}/documents` | 阅读权限，文档状态与进度，包括 published_revision、index_target_model、retry_count、retry_at |

详见 [规格](../../specs/003-embedding-scheduling/spec.md)、[实施计划](../../specs/003-embedding-scheduling/plan.md) 和 [API 合约](../../specs/003-embedding-scheduling/contracts/api.md)。

## 验收

46 项 Python 测试全部通过，其中 23 项为新增调度用例；真实 20 条查询的 100 个命中及分数完全相同。主库维持 78 篇京东售后文档可召回。详细结果见 [验收报告](../../specs/003-embedding-scheduling/acceptance.md)。

多副本部署与跨实例容量验证请参阅 [分布式部署说明](distributed-deployment.md) 和 [统一应用验收](../../specs/005-unified-application-service/acceptance.md)。
