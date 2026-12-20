# KBase 项目文档

KBase 是一个以 Go 应用、独立模型服务和 React 工作台为核心的多团队知识库与文档召回平台。支持团队和知识库成员权限、层级目录、批量导入、协同写作、来源可追溯的知识检索及在线评测。

## 开发文档

- [仓库精简与回归验收](repository-cleanup.md)

- [代码架构与功能模块](architecture.md)
- [分布式服务部署与扩容](distributed-deployment.md)
- [统一应用服务规格](../../specs/005-unified-application-service/spec.md)
- [统一应用服务验收](../../specs/005-unified-application-service/acceptance.md)
- [分布式规格](../../specs/004-distributed-recall-service/spec.md)
- [分布式验收报告](../../specs/004-distributed-recall-service/acceptance.md)
- [算法链路与模块实现](algorithms.md)
- [召回质量回归基线](retrieval-regression.md)
- [多副本混合负载压测](load-testing.md)
- [模型 Provider 接入与扩展](model-providers.md)
- [通用 Query 接口与知识库 Token](query-api.md)
- [向量化排队与更新机制](embedding-jobs.md)
- [Embedding 调度规格](../../specs/003-embedding-scheduling/spec.md)
- [Embedding 调度验收报告](../../specs/003-embedding-scheduling/acceptance.md)
- [开发环境、启动与验证](development.md)
- [产品规格](../../specs/002-python-knowledge-recall-service/spec.md)
- [实施计划](../../specs/002-python-knowledge-recall-service/plan.md)
- [任务及进度](../../specs/002-python-knowledge-recall-service/tasks.md)
- [完整业务 API 合约](../../specs/002-python-knowledge-recall-service/contracts/api.md)

后续的产品架构、算法模块、模型接口、业务 API 与开发运行说明在本目录维护。产品需求变更同步更新对应的 Spec Kit 规格、计划与任务。以实际代码和验证结果为准。

- [Go 业务迁移与验收](go-migration.md)
