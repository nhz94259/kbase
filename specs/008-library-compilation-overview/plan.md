# Implementation Plan: 全库知识编译概览

## Summary

复用 MiniMax-M4 已有单篇编译接口，完成 78 篇真实文档的两类编译。新增授权后的全库聚合读接口，将现有目录、文档级摘要及事实编译成可浏览树，将实体与关系合并为可交互图谱。

## Technical Context

Go + PostgreSQL，现有 `backend/kbase/features/compile`；React/TypeScript 现有工作台和 ArtifactForceGraph，原 Embedding 与 Rerank 服务。数据来自当前 published_revision 的编译历史，选择最新的每文档每类型记录，通过轻量解析排除向量数组。

## Constitution Check

- 权限：调用现有 RequireLibrary，查询限定 team_id、library_id 和文档发布修订。
- 检索质量：只读聚合，不触及检索、模型得分、原始文件、向量及文档发布逻辑。
- UI：工作台知识编译页保留单篇入口，增加全库模式；默认显示全库覆盖率、可搜索图谱及可展开树。
- 验证：针对聚合去重、无效端点、事实来源编写测试；使用真实既有京东库运行核验。

## Project Structure

### Documentation (this feature)

- `spec.md`、`plan.md`、`tasks.md`、`acceptance.md`

### Source Code (repository root)

- `backend/kbase/features/compile/library.go` 只读聚合及授权查询。
- `backend/kbase/features/compile/library_test.go` 聚合、来源及悬空关系测试。
- `backend/kbase/features/compile/compile.go` 注册聚合接口，单篇历史可选文档过滤。
- `backend/kbase/tests/api_integration_test.go` 检查跨团队聚合访问。
- `web/src/pages/knowledge-workspace/features/library-compilation.tsx` 全库树、图谱、覆盖率和来源详情。
- `web/src/pages/knowledge-workspace/features/compilation.tsx` 全库/单篇切换，共享知识库选择。

## Complexity Tracking

复用已生成的产物，聚合计算无需额外大模型调用。使用名称规范化、实体类型、可信关系标签作为去重键，保留来源；聚合不添加猜测关系。无新增数据库 schema。当前批处理以单篇 API 并发执行，分阶段检查真实结果。
