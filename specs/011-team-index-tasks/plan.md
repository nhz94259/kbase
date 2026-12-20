# Implementation Plan: 团队索引任务

## Summary

新增授权的团队级索引任务读取接口，使用当前 documents 状态及发布修订计算状态和汇总。扩充列记录文档内容更新时间、更新人及来源，v12 数据库通过事务升级至 v13。新页面复用现有状态、表格及失败重试 API。

## Technical Context

Go, PostgreSQL, KBase 当前文档服务、React、TypeScript、Vite、TanStack Query。授权文库由数据库成员关系确定。使用只读 Repeatable Read 事务保证统计与分页一致。

## Constitution Check

保留原召回算法和模型；新增索引视图仅查询元数据。文库范围和权限严格由服务端验证，更新人由真实调用者确定，系统同步及历史未知明确标识。

## Project Structure

- `backend/kbase/core/core.go`: v13 增量迁移。
- `backend/kbase/documents/index_tasks.go`: 团队级读取、筛选、汇总。
- `backend/kbase/documents/write.go` / `backend/kbase/features/sources/sources.go`: 内容更新元数据。
- `web/src/pages/knowledge-workspace/ingestion/index-tasks.tsx`: 索引任务页。
- `web/src/services/knowledge-workspace-document-service.ts`: API 适配。

## Validation

真实 PostgreSQL 集成用例覆盖旧库升级、真实更新人、跨库/团队权限、状态、分页、查询、旧索引版本与重试。前端格式、类型、构建，运行预览服务验收。
