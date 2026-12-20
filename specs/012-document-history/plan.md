# Implementation Plan: 文档历史版本

## Summary

增加 v14 文档修订表与事务内自动快照触发器，覆盖全部内容写入路径。快照引用既有不可变原文件，当前记录迁移回填，索引发布时更新历史标记。授权历史接口支持列表、内容/下载、版本命名与恢复。

## Technical Context

Go、PostgreSQL、现有文件存储、索引队列；React、TypeScript、TanStack Query、既有 Markdown 阅读与 diff 库。独立模型服务接受升级后的数据库 schema。

## Constitution Check

数据库持续校验文库权限，恢复使用期望修订号和现有事务与队列，保留检索算法及模型契约；拒绝活跃协同会话并防止过期会话覆盖恢复的内容。

## Project Structure

- `app/kbase/core/schema_v14.sql`、`core.go`：迁移与快照。
- `app/kbase/documents/history.go`：授权、预览、版本命名与恢复。
- `app/kbase/collaboration/`：过期会话防护。
- `web/src/pages/knowledge-workspace/documents/document-history.tsx`：历史页。
- `web/src/pages/knowledge-workspace/libraries/library-space.tsx`：右键入口。

## Validation

真实 PostgreSQL 集成测试、类型检查、局部 lint、构建、独立预览中的真实修改、版本恢复、召回和 UI 操作；固定召回基线。
