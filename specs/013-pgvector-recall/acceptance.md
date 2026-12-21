# pgvector 精确召回与 10 QPS 验收

## 结论

pgvector 开发、数据迁移、向量组隔离、索引发布和召回质量验证通过。主文库 1,000 篇文档的数据库及混合候选阶段通过 10 QPS 开放环测试。使用本机独立模型服务的完整召回链路在 10 QPS 下未达到吞吐和成功率目标，不能据此验收生产全链路容量。

## 环境

Apple M1 Pro（10 核 CPU，16 GiB 共享内存）；独立 PostgreSQL 16 + pgvector 0.8.1，两个真实 Go 应用副本、独立 Nginx 网关、独立 Embedding 和 Rerank 服务，使用既有真实权重 `BAAI/bge-small-zh-v1.5` 和 `BAAI/bge-reranker-base`。基准配置 CPU 每模型 2 线程、全局推理并发 1。测试数据库从已有 v14 预览快照逻辑复制，文件目录独立，已有部署未切换。

## 迁移与准确率

| 验收项目 | 结果 |
| --- | --- |
| v14 → v15 | 258 个既有向量逐字节与原 float32 内容一致，原片段 ID、维度、模型标识一致 |
| 真实数据库回归 | 新库迁移、任务发布、文档历史、原始索引切换、权限集成用例通过 |
| 多文库 | 单库 Token 在两组实际已索引数据上分别只返回自身命中，双向跨库请求均 403；成员双库评测返回两组授权结果 |
| JD 质量基准 | 20/20 查询 Top5 ID、排序、文本与历史一致，模型分数最大绝对差 0 |
| 千篇文档 | 主库 1,000 篇 / 2,000 片段，第二组 10 篇 / 20 片段；全部真实上传、解析、向量化并发布，共约 145.1 秒，无失败 |
| 千篇标注质量 | 20/20 实际 Query 含目标文档，Top1 100%、Top5 100%，CPU 顺序请求 P95 6.49 秒 |
| 千篇候选基准 | 20 组真实查询向量对整个主库进行原 Go 精确向量、BM25 和 RRF 对照，候选 ID 和顺序全部一致 |
| 独立模型及导入 | v12-v15 模型兼容及两种目标数据库 SQLite 导入，真实 PostgreSQL 测试 7 项通过 |
| Go | 构建及帮助启动、`./app/kbase/...` 单元、文档/解析队列/检索专用集成测试通过；真实替换文档与在线评测通过。实际跨团队、Token、MCP 权限定向测试通过 |

另一次包含 Agent 的扩展权限套件有一个与此次迁移无关的配置失败。验收环境未配置可用 Chat 服务，Agent 的运行入口在权限检查前返回 503；该功能代码未变更，检索/MCP 权限子用例单独复测通过。

## 10 QPS 实测

主库包含 1,000 篇由既有售后指南测试生成器生成的 TXT、Markdown、CSV 文档。每次试验以每秒 10 次开放环到达率发送 300 次请求、持续约 30 秒。全链路使用不同的查询，客户端请求超时 15 秒，Rerank 等待超时 8 秒。候选阶段对 20 条提前由真实 Embedding 计算的查询向量循环压测，计时包含真实数据库授权、pgvector 相似度、边界复算、BM25 和 RRF，不计模型 RPC。

| 场景 | 成功/总数 | 实际完成 QPS（含尾部） | 成功请求 P95 |
| --- | ---: | ---: | ---: |
| pgvector + 完整混合候选阶段 | 300/300 | 9.984 | 152 ms |
| 完整链路，CPU 模型 | 2/300 | 0.0445 | 14.98 秒（2 个样本） |
| 完整链路，Apple MPS 同权重 Rerank | 11/300 | 0.245 | 14.12 秒（11 个样本） |

CPU 全链路：41 个 HTTP 503 返回模型容量等待超时，其余 257 个客户端读超时。Apple MPS：39 个 HTTP 503、250 个客户端读超时。两轮请求到达率实际均为 10 QPS（调度滞后 P95 小于 3 毫秒），成功吞吐仅为上表数值。超载下候选阶段结果仍在授权文库范围内，CPU 所有成功查询均为目标 Top1；MPS 成功的 11 条中 10 条 Top1、11 条 Top5。

实测真实 50 对文本重排序同模型，CPU 5.98 秒、MPS 1.16 秒，完整相关性排序一致，实际模型分数最大差 4.17e-6。该 GPU 性能验证未替换原 CPU 基准与生产配置，完整链路 10 QPS 目标仍未通过。

当前每条 Query 最多保留 50 个候选，10 QPS 的重排序服务需要支持最多约 500 对文本每秒的真实评分，还须保留在线并发时延余量。在满足这项容量之前不能宣告生产 10 QPS 验收成功。

## 证据

- `.cache/kbase-go/pgvector-acceptance/migration-result.json`
- `.cache/kbase-go/pgvector-acceptance/retrieval-baseline.json`
- `.cache/kbase-go/pgvector-acceptance/load/index-result.json`
- `.cache/kbase-go/pgvector-acceptance/load/quality-result.json`
- `.cache/kbase-go/pgvector-acceptance/candidate-result.json`
- `.cache/kbase-go/pgvector-acceptance/load/qps-10-result.json`
- `.cache/kbase-go/pgvector-acceptance/mps-load/qps-10-result.json`
- `.cache/kbase-go/pgvector-acceptance/mps-result.json`
- `.cache/kbase-go/pgvector-acceptance/group-scope-result.json`

复现脚本 `app/benchmarks/pgvector_load.py`、`app/kbase/search/pgvector_load_test.go`。验收预览 `http://127.0.0.1:57543/knowledge-workspace`。
