# KBase 代码架构

```text
cmd/kbase_server/           Go 应用入口
backend/
├── kbase/
│   ├── core/              PostgreSQL、会话及团队权限
│   ├── access/            团队、库、成员、API Token
│   ├── documents/         文件、目录、正文、讨论
│   ├── ingestion/         解析、OCR、持久队列、索引原子发布
│   ├── collaboration/     Yjs、WebSocket、共享草稿与在线光标
│   ├── algorithms/        BM25、稠密召回、RRF 及模型 RPC
│   ├── search/            通用 Query 及授权
│   ├── evaluation/        在线评测
│   ├── features/
│   │   ├── agent/         原生 Harness 工作流
│   │   ├── compile/       原生知识编译、图谱、结构化产物
│   │   ├── memory/        团队记忆、事实及检索
│   │   ├── sources/       原生连接器、定时同步
│   │   ├── mcp/           单库 Token 授权的 MCP
│   │   └── chat/          独立 OpenAI 兼容对话模型
│   └── tests/            真实 HTTP 集成回归
├── knowledge_workspace/   独立模型服务、历史数据迁移工具
├── benchmarks/            混合负载与质量检查
└── deploy/                Compose、模型镜像、统一网关
internal/                   KBase 依赖的 RAGFlow Go 组件
web/                        React 工作台
```

统一 Nginx 入口向 Go 应用副本池提供 HTTP/WS 路由。业务副本共享 PostgreSQL 和原件、图片文件卷；索引租约及检查点支持故障恢复。模型服务独立扩容，召回和重排序保持既有模型合同。新增功能依据团队、知识库和成员角色校验。

```mermaid
flowchart LR
  U[工作台或外部 Query] --> G[Nginx]
  G --> A[Go 应用副本池]
  A --> DB[(PostgreSQL)]
  A --> F[(共享文件卷)]
  A --> E[Embedding 服务池]
  A --> R[Rerank 服务池]
  A --> C[Chat 模型服务]
  E --> DB
  R --> DB
```

详见 [分布式部署](distributed-deployment.md) 与 [Go 验收](go-migration.md)。
