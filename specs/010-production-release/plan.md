# Implementation Plan: KBase 正式部署切换与多副本验收

**Branch**: `codex/go-kbase-migration` | **Date**: 2026-12-20 | **Spec**: [spec.md](spec.md)

## Summary

使用当前清理后的完整源码构建 Linux arm64 应用镜像及独立模型镜像，以当前正式数据库的只读备份和文件拷贝创建隔离集群。验证 Go API、模型与固定召回以及双副本混合负载后，保留原应用容器及备份，滚动切换正式入口并检查。完成验收记录及远端提交。

## Technical Context

- **Languages**: Go、React/TypeScript、Python 模型服务。
- **Deploy**: Docker Linux arm64、Nginx、PostgreSQL、共享文件目录。
- **Testing**: `bash build.sh --test`、`bash build.sh --test-integration-go`、独立模型测试、`backend/benchmarks/mixed_load.py`、固定召回脚本。
- **Constraints**: 保持正式数据库和文件路径，模型权重及接口保持一致，保留切换前的镜像和数据备份。
- **Target**: 正式入口 `127.0.0.1:9380` 的两个 Go 应用副本，两个独立模型服务。

## Constitution Check

- 已确认 UI 与团队隔离保持；使用真实 API 验证角色与权限。
- 复用 Go 业务及独立模型路径，固定召回评分规则和索引数据不变。
- 压测数据与正式数据隔离，凭据与备份置于忽略目录，验收摘要进入仓库。
- 出现错误先诊断并在隔离场景修复，正式切换具备回滚路径。

## Project Structure

- `Dockerfile` / `backend/deploy/` — 应用镜像与模型镜像部署。
- `backend/kbase/tests/` / `backend/kbase/ingestion/` — 真实业务、队列及权限测试。
- `backend/benchmarks/mixed_load.py` — 并发导入和查询验收。
- `specs/010-production-release/` — 本次验收标准及结果。
- `.cache/kbase-go/` — 私有备份、日志及临时测试数据。

## Phase 0: Research

正式服务使用两容器与宿主的独立模型进程，正式库和预览库独立。以正式库的快照为本次隔离数据来源。沿用原模型服务和网关配置，保留原容器和镜像以便回滚。

## Phase 1: Design & Contracts

保持现有 API、模型 RPC、数据库 schema 及召回排序合同。检查健康、团队权限、Token、文档读取/修改、评测、Agent、Memory、数据源与 MCP。先隔离运行两个候选应用副本，经压测确认后逐个替换正式上游，保留原容器。最后运行正式固定评测并确认远端提交。

## Phase 2: Acceptance and delivery

参见 [tasks.md](tasks.md)。
