# Implementation Plan: KBase Go Migration

**Branch**: codex/go-kbase-migration | **Date**: 2026-12-20 | **Spec**: [spec.md](spec.md)

## Summary

将 KBase 业务逻辑迁移到 Go，保留独立模型 RPC 和已确认 Web 应用。迁移先在隔离的 PostgreSQL v12 数据库复现原有 Query 和会话，再逐项迁移可写接口、协同和后台任务，最后将 RAGFlow 特色模块接入受团队权限约束的业务入口。

## Technical Context

- Go 1.27.4、现有 RAGFlow Go 模块、PostgreSQL、共享持久文件目录。
- 当前独立模型服务采用原内部 HTTP JSON 合同、鉴权 Token、全局并发队列。
- React/TypeScript Web 工作台及原接口合同。
- 真实验收数据：78 篇 JD 售后文档，20 条固定查询，006 混合负载矩阵。

## Constitution Check

团队身份、库级角色均从数据库校验，不能信任客户端选择。对旧业务保留算法及现有数据；正式上线前确保全量验收，用户数据不被破坏。模型服务独立部署。

## Project Structure

```text
backend/
  kbase/
    core/                 Go 应用的持久化、鉴权和公共合同
    algorithms/           BM25 / dense / RRF / rerank
    search/               Token Query 及授权
    access/               团队、库及成员管理
    evaluation/           评测快照
    documents/            文件、目录、正文、讨论
    ingestion/            持久任务和解析
    collaboration/        Yjs 同步
    features/             团队特色模块接入
  knowledge_workspace/    迁移期验收参考及独立模型入口
  deploy/
cmd/kbase_server/         Go 入口
internal/                 被复用的 RAGFlow Go 实现
web/                      原有 UI
```

## Phases

1. 冻结 API、账号、库权限和模型合同；搭建隔离的 Go 运行环境。
2. 端到端移植检索、Token、会话及评测，验证真实模型排名和分数。
3. 迁移所有用户可写文档管理、解析、向量调度和协同接口，新增 API 和并发回归。
4. 对接原 Go Agent、知识编译、图谱、Memory、数据源和 MCP；按团队现有身份隔离资源。复用 upstream 原生服务，数据及权限适配显式验收。
5. UI 接入及端到端、同条件多副本混压；全部通过后切换现有服务。

生产切换为最后一个验收任务。

## 特色能力第二轮实现

沿用工作台的绿色主色、浅灰导航、紧凑表格及文档版式。以 RAGFlow 的工作流画布和节点设置、数据源分类与参数表单、编译产物导航、Memory 列表与 MCP 工具展示为产品参照。复用现有 React Flow、动态表单、ForceGraph、Button、Dialog、Badge 与 Tooltip 组件。功能边界由 Go 模块的路由与权限决定，已有文档工作台、在线评测与检索算法保持原合同。所有可写动作、异步执行状态与空态需要能在浏览器中实际操作。

新数据源使用 Go connector registry，保存加密参数、时间间隔、租约、执行记录；业务副本间共享数据库。工作流存储节点、边、坐标及提示词，执行使用原生 Harness StateGraph；初始支持开始、检索、记忆、对话、结果节点和条件分流，保留已有简单 Agent 入口。Memory 读写通过团队权限检查和向量化服务。以已有规格的固定模型作为所有验收的基准。

2026-12-20 交互确认：五项特色能力直接纳入主侧栏（`view=agent`、`compilation`、`memory`、`sources`、`mcp`），移除独立集合页的顶部标签。编译、数据源和 MCP 将知识库选择器融入功能标题工具栏，使用 URL 记录选中的知识库范围。知识库目录、在线评测、团队切换仍按现有工作台导航交互运行。
