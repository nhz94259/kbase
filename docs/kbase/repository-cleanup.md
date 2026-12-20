# 仓库精简与回归验收

2026-12-20，本次工作将 KBase 收敛到 Go 业务应用、React Web 工作台及独立模型服务。保留用户已有数据库、文档、图片、模型配置和历史验收证据。

## 保留的运行路径

| 模块 | 路径 |
| --- | --- |
| Go 应用入口 | `cmd/kbase_server/main.go` |
| 团队、文档、权限、协作、索引、召回、评测、特色能力 | `app/kbase/` |
| 复用的 Go 解析、编译、Harness、连接器与 MCP 组件 | `internal/` |
| Embedding、Rerank 独立模型 API | `app/knowledge_workspace/services/` |
| 模型 Provider、分布式限流与一次性数据迁移 | `app/knowledge_workspace/algorithms/`、`core/` |
| Web 工作台 | `web/` |
| 容器部署 | `app/deploy/` |
| 本地构建准备 | `deps/`、`tools/scripts/` |

清理原桌面端源码、桌面 Web 路由及生成产物、原 OSS 独立服务和 CLI、旧 Python 业务入口及团队/文档/检索/评测/协作/队列实现、无业务依赖的上游组件和页面、旧部署及测试入口。Go 依赖和 Web 依赖按实际引用缩减，模型适配实现和复用的解析算法保持原先行为。历史数据迁移工具及模型接口测试继续可用。

## 验收结果

| 项目 | 结果 |
| --- | --- |
| Go 应用重新构建及 `-h` 启动 | 通过 |
| Go 单元回归（KBase 及保留的共享模块） | 通过；原 PDF 旋转字符定位的 rot90 子测试已有基线失败，复验排除该已知项 |
| 真实 Go API 双副本集成 | 团队/权限隔离、Token、PDF 图片、文档更换、目录、在线评测、Agent、Memory、数据源同步和调度通过 |
| Go 索引并发集成 | 租约、检查点、模型身份、进程故障恢复、版本发布通过 |
| Python 模型及迁移回归 | 18 项通过，包括真实 PostgreSQL 限流及历史 SQLite 向量字节迁移 |
| Web 新依赖环境安装、类型检查、构建 | 通过 |
| Web 单元测试 | 11 套、91 项通过 |
| 京东售后固定基线 | 20/20，Top 5 顺序及片段完全一致，最大分数误差 0；最终预览切换后再次通过 20/20 |
| 双副本混合负载 | 128/128 文档成功入库，24/24 查询成功，20/20 基线匹配，最大分数误差 0，数据及向量完整性检查通过 |

混合负载采用 2 个 Go 应用副本、16 路上传和 4 路在线查询，独立模型服务与生产数据的隔离副本。索引吞吐量约 5.26 文档/秒，查询 P95 为 31.27 秒。之前同规格运行分别为 5.74 文档/秒和 31.88 秒，单次本地压测会受到机器资源影响。

本次使用同一固定召回样本、模型标识和原数据库向量。验证了原排名、分数、命中片段、模型合同与权限隔离。

## 本地证据

- `.cache/kbase-go/cleanup-retrieval-baseline.json` — 隔离环境 20 个问题逐项比较。
- `.cache/kbase-go/cleanup-final-live-baseline.json` — 最终预览运行的 20 个问题逐项比较。
- `.cache/kbase-go/cleanup-api-final.log` — 真实 Go API 集成。
- `.cache/kbase-go/cleanup-go-integration.log` — 索引队列集成部分通过。
- `.cache/kbase-go/cleanup-go-final-suite.log` — 保留的 Go 单元测试复验。
- `.cache/kbase-go/pdfium-baseline-test.log` — 清理前已存在的 PDF 旋转字符定位测试失败。
- `.cache/kbase-go/cleanup-model-tests-final.log` — 模型服务、容量及迁移回归。
- `.cache/kbase-go/cleanup-web-clean-final.log` — 全新 npm 依赖环境下的测试与构建。
- `.cache/kbase-go/cleanup-qa-f9155e8c/mixed-load/summary.json` — 隔离混合负载统计。

本地预览继续使用 `http://127.0.0.1:9477/knowledge-workspace`。生产 Compose 配置已通过解析检查，正式服务的切换与多副本验收详见 [正式发布验收](../../specs/010-production-release/acceptance.md)。

## 客户端及目录精简复验

移除原 Python 客户端及其独立发布流程，业务 API 仍由 Go 应用提供。模型服务和迁移工具继续使用独立的 Python 环境。目录调整为 `app/` 后，验证路径、容器构建及部署配置同步更新；模型服务支持 Go 自动升级后的 v13 数据库。

隔离数据库从 v12 升级至 v13 并启动双应用副本，模型接口及迁移测试 19 项通过，Web 测试 11 套、91 项通过。真实 API 集成验证包含团队及知识库权限、文档、图片、评测、索引队列和数据源。Go 回归复验沿用上文记录的 rot90 已知失败排除项。

固定京东售后召回基线 20/20 通过，排名、片段及分数完全一致。双副本混合负载以 16 路上传、4 路查询运行，128/128 文档完成索引，24/24 查询成功，20/20 固定问题通过，最大分数误差 0，向量及索引完整性通过。索引速率 4.82 文档/秒，查询 P95 22.79 秒。
