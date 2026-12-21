# 多副本混合负载压测

## 运行环境

Apple M1 Pro、10 核、16 GiB，单机真实 PostgreSQL、Nginx、1/2/4 应用进程和独立模型服务。实际模型 `BAAI/bge-small-zh-v1.5`、`BAAI/bge-reranker-base`，CPU 推理，单模型进程 2 计算线程。固定模型矩阵每类全局并发 1；补充实验重排序模型 2 副本、全局并发 2。使用冻结 JD 知识召回基线及隔离的 TXT、Markdown、CSV 多片段导入文档。

## 已测容量

| 应用副本 | Embedding / Rerank 副本 | 文档 | 上传 / 查询并发 | 上传篇/秒 | 发布索引篇/秒 | Query QPS | Query P50 / P95（秒） |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 / 1 | 0 | 0 / 4 | — | — | 0.192 | 20.85 / 21.20 |
| 1 | 1 / 1 | 128 | 16 / 4 | 53.12 | 3.41 | 0.192 | 21.16 / 22.30 |
| 2 | 1 / 1 | 128 | 16 / 4 | 50.21 | 4.85 | 0.191 | 21.14 / 21.68 |
| 4 | 1 / 1 | 128 | 16 / 4 | 46.72 | 4.66 | 0.189 | 21.29 / 23.11 |
| 4 | 1 / 1 | 256 | 32 / 8 | 50.96 | 4.26 | 0.184 | 43.54 / 48.84 |
| 4 | 1 / 2 | 128 | 16 / 4 | 47.05 | 4.34 | 0.245 | 14.13 / 22.50 |

- 768 篇新文档、1536 个向量片段全部发布，140 次 Query 全部成功；120 条固定 JD 基线查询的 600 个 Top5 命中片段 ID、排序、原文、得分完全一致。索引失败、自动重试、残余任务均为 0。
- 高峰组 256 篇文档、32 并发上传，上传 P95 为 0.71 秒；索引约 60.07 秒完成，最高排队 251 篇。在线 8 并发时 P95 48.84 秒，24/24 请求成功。
- 固定模型资源时，1→2 应用副本使索引吞吐增加约 42%，增加到 4 个应用副本时索引吞吐的变化较小。在线总吞吐约 0.19 QPS，实际 Rerank 等待队列及 CPU 利用率表明模型是当前主要约束。
- 4 App 下增至 2 Rerank 副本，Query QPS 提升约 30%，中位延迟下降约 34%，P95 仍约 22.50 秒。Rerank 进程组 RSS 峰值从约 947 MiB 提升至 1952 MiB，平均 CPU 从约 178% 上升至 249%（每核 100%）。同主机模型竞争 CPU 和内存，实际部署需要独立衡量模型容量。

## 验收和复现

- [压测规格](../../specs/006-mixed-load-acceptance/spec.md)
- [完整验收报告](../../specs/006-mixed-load-acceptance/acceptance.md)
- [逐场景结果 CSV](../../specs/006-mixed-load-acceptance/results/comparison.csv)
- [详细 JSON](../../specs/006-mixed-load-acceptance/results/summary.json)
- [真实压测命令和脚本](../../app/benchmarks/README.md)

这些数值对应本机实际模型与 78 文档固定查询集合，负载每场景为 20–24 条查询、测试一次，不能直接推算大索引或 GPU 生产容量。目标环境需要独立设置 SLA、模型预算和长时间压力矩阵。

## pgvector 千篇文档开放环验收

`app/benchmarks/pgvector_load.py` 使用真实 HTTP 上传、实际模型发布以及外部单库 Token Query。主库 1,000 篇，另一个文库保留 10 篇相同文本用于隔离验证。先 `prepare`，全部发布后执行 `quality` 与 `load --qps 10 --duration 30`。压测在指定时间按固定到达率发送不同查询，统计成功吞吐、错误、调度滞后与延时；存在召回错误时返回非零状态并保留报告。凭据环境变量及私有 Token 文件不进入 Git。

候选阶段可用 `bash build.sh --test-manual ./app/kbase/search -run TestPGVectorCandidate10QPS` 测量，提前使用真实模型生成查询向量，同历史 Go 精确候选及 RRF 比较，计时不包含模型 RPC。候选阶段需设置隔离环境的数据库、数据目录、内部模型服务 URL 和 Token，并设置 `KBASE_VECTOR_FIXTURE` 指向 prepare 生成的私有 fixture 文件。参见 [pgvector 规格](../../specs/013-pgvector-recall/spec.md) 和 [实测验收](../../specs/013-pgvector-recall/acceptance.md)。
