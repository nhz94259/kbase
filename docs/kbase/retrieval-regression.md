# 召回质量回归基线

## 后端目录重构验收（2026-12-20）

使用现有京东售后客服知识库的 78 篇已索引文档，以及重构前固定的 20 条查询和已保存的 Top 5 结果。模型、知识库范围、索引数据及查询原文相同。重构后通过通用 Query API 重新执行所有查询，对比片段 ID、返回顺序、原文和评分。

| 指标 | 重构前 | 重构后 |
|---|---:|---:|
| Top 1 命中 | 18/20（90%） | 18/20（90%） |
| Top 3 命中 | 20/20 | 20/20 |
| Top 5 命中 | 20/20（100%） | 20/20（100%） |
| MRR@5 | 0.9417 | 0.9417 |

- 全部 20/20 条查询的五个命中片段 ID 及顺序完全相同。
- 全部 20/20 条查询的返回原文完全相同。
- 100 个命中片段的重排序分数最大绝对差值为 0.0。
- 模型为 `BAAI/bge-small-zh-v1.5` 和 `BAAI/bge-reranker-base`，使用本地真实权重。
- 通用 Query 调用期间，数据库中的评测记录数量保持不变。京东售后库仍有原有 20 条保存记录。
- 使用原有设备电源接线 PDF 复验图片命中，排名第 2，返回第 1 页、片段位置和图片位置，授权图片接口正常返回原图。

本机回归输入位于 `.cache/python-knowledge-workspace/jd-aftersales-benchmark/evaluation-progress.json`。本次逐题对比结果位于 `.cache/python-knowledge-workspace/structure-refactor/retrieval-regression.json`，汇总位于同目录 `retrieval-summary.json`。

本次仅重组算法代码及增加独立模型接口、通用 Query API；原有中文分词、文档分块、BM25 参数、向量相似度、RRF 常数、候选数量、本地模型推理和重排序参数保持一致。以后结构调整采用这一固定评测集验证；有意变更模型或算法时记录变更前后的检索指标与逐题结果。

## 知识库 Token 鉴权改造回归

在主库 SQLite 数据的隔离副本上签发该售后知识库 Token，使用相同的模型重新执行全部 20 条固定查询。20/20 条查询的 Top 5 片段 ID、顺序、原文及 100 个得分均完全一致，最大绝对分差 0.0。逐题结果保存在本机 `.cache/python-knowledge-workspace/structure-refactor/token-retrieval-regression.json`。

## Embedding 调度增强回归

使用 v9 主库备份的隔离副本升级至 v11，执行固定 20 条售后查询，100 个片段 ID、排序、正文及实际模型评分均完全一致，最大分差 0.0。逐题结果见本机 `.cache/python-knowledge-workspace/structure-refactor/scheduling-retrieval-regression-v11.json`。详见 [验收报告](../../specs/003-embedding-scheduling/acceptance.md)。

## 分布式架构回归

使用真实 PostgreSQL 迁移及两个分别部署的检索进程，交替经独立 Embedding、Rerank 模型 HTTP 服务执行原有 20 条查询；100 个片段 ID、排序、正文及分数完全一致，最大绝对分差 0.0。主库原 83 个向量片段字节迁移前后相同。[分布式验收报告](../../specs/004-distributed-recall-service/acceptance.md)。

## 统一应用服务回归

在真实 PostgreSQL 隔离库中，两个完整应用副本交替调用原有真实 Embedding 和 Rerank 模型服务，20/20 条固定问题的 Top5 顺序、100 个片段 ID、原文及评分完全相同，最大绝对分差 0.0。Top1 为 90%，Top3、Top5 为 100%，MRR@5 为 0.9417。逐题证据位于本机 `.cache/python-knowledge-workspace/distributed/unified-retrieval-regression.json`。见 [统一应用服务验收](../../specs/005-unified-application-service/acceptance.md)。

## 多副本混合负载回归

固定真实模型容量，应用 1/2/4 副本及高峰测试期间，和额外 2 重排序副本场景累计执行 120 条原始固定问题（含 20 条纯查询基准），600/600 个 Top5 片段顺序、ID、正文、得分与既定基线完全一致。最大绝对分差 0.0。入库与召回混合压力下累计处理 768 个新文档和 1536 个有效向量，140 次在线查询全部成功。见 [006 压测验收](../../specs/006-mixed-load-acceptance/acceptance.md)。
