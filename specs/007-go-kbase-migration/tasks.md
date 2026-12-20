# Tasks

## Setup
- [X] T001 建立规格、迁移架构、数据合同和基准记录。
- [X] T002 验证 Go 1.27.4 环境与 PostgreSQL 隔离副本可用。
## US2 and US1 foundation
- [X] T003 [US2] 编写候选、稳定排序和真实模型 Query 契约用例 backend/kbase/algorithms 与 backend/kbase/search。
- [X] T004 [US2] 移植算法和模型 RPC 至 backend/kbase/algorithms。
- [X] T005 [US1] PostgreSQL、账号与库权限、Token 鉴权基础 backend/kbase/core。
- [X] T006 [US2] 实现 Query 与在线评测及历史授权 backend/kbase/search、evaluation；实际 Go 入口。
- [X] T007 [US2] 在冻结的 20 条真实基准上验证全部命中及分数。
## US1
- [X] T008 [US1] 团队知识库成员权限与 Token 管理 API。
- [X] T009 [US1] 文档文件、目录、正文写入、讨论、图片、版本接口。
- [X] T010 [US1] 协同 Yjs 与跨副本事件。
- [X] T011 [US1] 使用 RAGFlow 解析、向量调度、更新与租约恢复，实现上传到检索完整链路。
## US3
- [X] T012 [US3] 六项特色能力复用与团队隔离，包括基础 Agent 问答、编译、图谱、Memory、RSS/Atom 连接器、MCP。
- [X] T013 [US3] 特色真实端到端及越权测试、Web 团队入口。
## US4
- [X] T014 [US4] 完整服务部署及迁移测试、现有全部 API 与 UI 测试。
- [X] T015 [US4] 重跑混合负载 1/2/4 副本，统计吞吐、延迟、稳定性和质量；记录可复现证据。
- [X] T016 [US4] 全部验收通过后切换现有服务。

## Continued acceptance
- [X] T017 补齐全部 58 项 Python 产品测试的对应 Go 回归，尤其异常恢复、模型变更与 SQLite 历史库迁移。
- [X] T018 完成 Agent 可视化工作流、其他上游数据源连接器与定时同步的复用；扩展 Memory 管理。
- [X] T019 在目标 Linux 容器环境实际构建、运行与验证镜像。
- [X] T020 特色能力中文产品级 UI：工作流列表和画布、编译历史和图谱、Memory 管理、数据源分类及日志、MCP 连接工具。
- [X] T021 工作流持久化及原生图执行；节点权限、图校验、试运行和运行记录。
- [X] T022 原生连接器注册表、加密配置、持久化定时同步、文件类型保留与执行日志。
- [X] T023 Memory 更新、删除、检索和角色约束。
- [X] T024 逐项验证真实 UI、Go 与独立模型服务回归、冻结的召回基准、备份与正式切换。
- [X] T025 主侧栏统一导航及独立路由，按团队切换和知识库作用域验证五项真实页面。

本地验收、正式切换、范围与后续外部供应商实连记录见 [最终验收](acceptance-final.md)。
