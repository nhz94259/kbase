# Implementation Plan: 知识召回工作台导航

## Summary

恢复外部在线评测和知识编译入口，保留文档目录工作台。编译入口从五类精简为三类，页面索引增加可读章节和来源证据。支持从文档右键进入外部单篇编译。

## Technical Context

React、TypeScript、Vite、React Router，以及现有 KBase Go 业务 API。通过已授权团队和库对象发起请求，保留原始召回及编译接口。

## Constitution Check

沿用用户最终确认的导航，保存当前文档、编译产物、评测记录和授权模型，不修改业务召回算法。复用现有视觉组件和中英韩词典。

## Project Structure

- `web/src/pages/knowledge-workspace/index.tsx` 主导航及路由。
- `web/src/pages/knowledge-workspace/libraries/library-space.tsx` 文档目录及右键入口。
- `web/src/pages/knowledge-workspace/evaluation/evaluation.tsx` 多库评测及指定库预选。
- `web/src/pages/knowledge-workspace/features/{features,compilation,page-index-view}.tsx` 三类编译展示及页面索引。
- `web/src/locales/workspace-messages.ts` 新增中英韩文案。

## Validation

执行局部格式和 lint 检查、TypeScript 检查、workspace 构建；在运行中的预览环境验证最终实际菜单和各入口。保留真实评测与页面索引编译的验收记录。
