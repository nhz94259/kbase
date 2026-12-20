# 代码架构


```text
backend/
├── knowledge_workspace/
│   ├── app.py              统一 FastAPI 应用入口
│   ├── services/           独立模型 RPC、集群容量
│   ├── core/               配置、数据库、响应
│   ├── access/             账号、团队、知识库、权限
│   ├── documents/          文档、目录、原件、正文、讨论
│   ├── ingestion/          解析、OCR、分块、索引任务
│   ├── collaboration/      共享草稿、编辑房间、WebSocket
│   ├── algorithms/         可组合的算法和模型接口
│   │   ├── embedding.py    向量生成、格式验证、L2 归一化
│   │   ├── retrieval.py    BM25、余弦相似度双路召回
│   │   ├── ranking.py      RRF 候选合并与初排序
│   │   ├── reranking.py    相关性模型评分与最终排序
│   │   ├── pipeline.py     召回、初排、精排编排
│   │   ├── model_service.py 模型配置与调用
│   │   └── providers/      独立模型接口和推理适配
│   ├── search/             通用 Query 及检索范围
│   └── evaluation/         在线评测与记录
├── deploy/                 Docker Compose、容器镜像、统一网关
├── tests/
└── pyproject.toml
```

前端以 React + TypeScript + Vite 构建，工作台页面按 `auth/`、`teams/`、`libraries/`、`documents/`、`ingestion/`、`evaluation/`、`shared/` 组织在 `web/src/pages/knowledge-workspace/`。路由入口为 `web/src/routes.workspace.tsx`。

生产运行由 KBase 应用服务、Embedding 模型服务和 Rerank 模型服务组成。每个应用副本同时提供业务 API、工作台、文档管理、协同、解析、向量化调度、召回与排序。解析和向量化分别由应用内部的线程池执行。统一 Nginx 入口保持原工作台 URL，PostgreSQL 共享账号、文档、队列、检查点、索引、协同事件和模型容量信息。原件与图片存放在共享持久目录。应用与两种模型服务支持分别扩容。SQLite 入口用于本地开发与独立测试。

```mermaid
flowchart LR
  U[工作台与外部 Query] --> G[Nginx]
  G --> A
  subgraph A[应用服务副本池]
    API[业务 API / Web / 协同]
    P[解析线程池]
    E[向量化线程池]
    S[召回 / 初排 / 重排编排]
  end
  A --> DB[(PostgreSQL)]
  A --> F[(共享 RWX 文件卷)]
  E --> M[Embedding 模型服务池]
  S --> M
  S --> R[Rerank 模型服务池]
  M --> DB
  R --> DB
```

详见 [分布式服务部署与扩容](distributed-deployment.md)。
