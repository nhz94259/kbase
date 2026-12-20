# Tasks: 全库知识编译概览

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [X] T001 核对 78 篇发布文档、模型连通和已有六项 M4 编译产物，启动受控批量执行。

## Phase 2: Foundational

- [X] T002 实现当前修订、授权、每文档每类型最新产物读取，注册 `backend/kbase/features/compile/compile.go`。

## Phase 3: User Story 1

- [X] T003 [US1] 构建知识树摘要及事实源证据读取 `backend/kbase/features/compile/library.go`。
- [X] T004 [US1] 实现全库层级树及文档详情 `web/src/pages/knowledge-workspace/features/library-compilation.tsx`。

## Phase 4: User Story 2

- [X] T005 [US2] 合并图谱实体、关系及来源 `backend/kbase/features/compile/library.go`。
- [X] T006 [US2] 增加图谱搜索、选中实体及关系、来源详情 `web/src/pages/knowledge-workspace/features/library-compilation.tsx`。
- [X] T007 [US2] 聚合视图及单篇查看同步接入 `web/src/pages/knowledge-workspace/features/compilation.tsx`。

## Phase 5: User Story 3

- [X] T008 [US3] 验证聚合单元测试及授权接口 `backend/kbase/features/compile/library_test.go`、`backend/kbase/tests/api_integration_test.go`。
- [X] T009 [US3] 完成真实 78 篇两种编译，核验事实证据、链接及覆盖率。
- [X] T010 [US3] 启动新预览并检查真实全库树、图谱、回归测试及验收报告 `specs/008-library-compilation-overview/acceptance.md`。

## Dependencies & Execution Order

T001 独立于 T002–T007 并行运行；服务端读取与聚合先于 UI 串接。T008 与 T009 完成后执行 T010。
