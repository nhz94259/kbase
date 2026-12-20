# Implementation Plan: Embedding Scheduling

## Summary
沿用 Python 产品的 SQLite 持久化文档队列，加入租约、重试、向量检查点、发布版本及模型限流；保持召回算法及前端交互。

## Technical Context
Python 3.10+ / FastAPI / SQLite / NumPy / httpx / React。真实 Provider 使用现有模型权重或远程端点。单 API 进程下多个 Worker，数据库事务负责领取及发布。

## Constitution Check
PASS — 团队与库权限复用，数据库升级保留已有索引，界面使用真实状态，检索算法不变，按已存 20 条查询回归。

## Project Structure
- backend/knowledge_workspace/core/database.py — v10/v11 迁移
- backend/knowledge_workspace/ingestion/{queue,worker}.py — 领取、租约、调度、检查点、重试
- backend/knowledge_workspace/algorithms/providers/{runtime,capacity}.py — 模型容量
- backend/knowledge_workspace/algorithms/model_service.py — 查询优先及模型版本
- backend/knowledge_workspace/documents/{files,content,repository}.py — 上传、更新、任务接口
- backend/knowledge_workspace/search/repository.py — 已发布索引读取
- backend/tests/test_embedding_scheduling.py — 用例
- web/src/pages/knowledge-workspace/{documents,ingestion}/ — 队列状态、重建、明确替换
- docs/kbase/embedding-jobs.md — 操作与容量说明
