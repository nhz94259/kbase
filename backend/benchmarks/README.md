# KBase 多副本混合负载压测

使用真实 HTTP 上传及知识库 Token Query、独立 PostgreSQL、工作目录、独立模型服务和网关。默认矩阵：

| 场景 | 应用副本 | 新文档 | 上传并发 | 查询并发 | 在线问题 |
|---|---:|---:|---:|---:|---:|
| query-only | 1 | 0 | 0（配置 16，实际无上传） | 4 | 20 |
| app-1 | 1 | 128 | 16 | 4 | 24 |
| app-2 | 2 | 128 | 16 | 4 | 24 |
| app-4 | 4 | 128 | 16 | 4 | 24 |
| burst-app-4 | 4 | 256 | 32 | 8 | 24 |

模型容量固定为一套 Embedding 和一套 Rerank、每类全局并发 1。每份文档由固定文本生成 TXT、Markdown 或 CSV，包含多片段；同规模各组文件名和内容相同。每个混合场景预先索引一个唯一的锚点文档。20 条固定 JD 问题及 4 条正处于导入活动中的新库问题交错执行。批量上传开始且观察到持久任务积压后发起查询。

## 隔离环境

1. 准备空的独立 PostgreSQL，设置 `WORKSPACE_DATABASE_URL`；复制原文件和图片至独立 `WORKSPACE_DATA_DIR`，使用 `knowledge_workspace.core.migrate` 导入已保存的冻结 SQLite 快照（旧 JD 文档与索引）。
2. 设置正确的实际模型配置及私有 `WORKSPACE_INTERNAL_TOKEN`，单独启动两个模型进程：
   ```bash
   WORKSPACE_MODEL_ROLE=embedding backend/.venv/bin/python -m uvicorn knowledge_workspace.services.model_api:create_from_env --factory --app-dir backend --host 127.0.0.1 --port 9451
   WORKSPACE_MODEL_ROLE=rerank backend/.venv/bin/python -m uvicorn knowledge_workspace.services.model_api:create_from_env --factory --app-dir backend --host 127.0.0.1 --port 9452
   ```
   配置 `WORKSPACE_EMBEDDING_SERVICE_URL`、`WORKSPACE_RERANK_SERVICE_URL` 对应这两个测试地址。启动前或正式取样前实际运行一次每个模型的推理以预热权重。保持模型名、配置、线程数、容量相同。CPU 基线为每模型 2 个推理线程。
3. 设置 `KBASE_LOAD_PASSWORD`，为隔离库中的账号 admin 的登录密码。所有数据库、服务 Token 和账号凭据均由本地私有环境传入，不进入结果文件。

## 运行

从仓库根目录运行：

```bash
backend/.venv/bin/python backend/benchmarks/run_matrix.py \
  --fixture .cache/python-knowledge-workspace/jd-aftersales-benchmark \
  --output /path/to/new-evidence-directory \
  --embedding-pid <embedding_PID> --rerank-pid <rerank_PID>
```

矩阵自动启动 1→2→4 个应用进程和隔离 Nginx 容器，默认应用端口 9461–9464，网关端口 9493，结束后清理自己启动的进程与网关。使用 `--scenes` 可以选择指定场景。独立的测试数据库和模型服务由运行者维护。网关使用生产 Nginx 配置，并为本机进程指定独立上游池。

如果已有测试副本网关，可执行单场景：

```bash
backend/.venv/bin/python backend/benchmarks/mixed_load.py \
  --base-url http://127.0.0.1:9493 \
  --fixture .cache/python-knowledge-workspace/jd-aftersales-benchmark \
  --output /path/to/new-scenario-directory --label custom \
  --replicas 4 --documents 128 --upload-concurrency 16 \
  --query-concurrency 4 --app-pids <app_PID_1> <app_PID_2> <app_PID_3> <app_PID_4> \
  --embedding-pids <embedding_PID> --rerank-pids <rerank_PID>
```

`--replicas` 是场景记录；矩阵模式实际启动指定副本。单场景模式使用已有部署，进程 PID 仅用于采样。运行目录必须为新的目录。

## 结果与统计

每个场景包含 `uploads.jsonl`、`queries.jsonl`、`samples.jsonl`、`summary.json`。全矩阵汇总 `matrix-summary.json`。

- 客户端闭环并发：每个在途客户端只执行一条请求，完成后领取下一条，不设置外部请求速率。成功查询 QPS = 成功请求数 / 首次查询开始到最后请求完成的实际时间。上传吞吐类似。
- 索引吞吐 = 已完成文档或片段数 / 混合场景启动至最后一个文档观测发布的时间。索引耗时 = 队列入队到完成首次采样的差，精度受默认 1 秒采样周期影响。
- 最近秩 P50/P95/P99（20 或 24 个样本时 P99 即最大值），耗时是客户端到网关的端到端实测时间。除上传失败和查询失败记录外，摘要列明每条基准质量验证状态。
- `peak_model_waiters`、`peak_model_permits` 分模型记录，连接数取 PostgreSQL 当前 DB 的活动连接总数。CPU 为 OS ps 取样的滚动百分比（100% 对应一个逻辑核心），RSS 取各组进程之和，非模型 GPU/磁盘指标。
- 验收校验全部上传文件哈希、文档 ID、版本和实际向量维度、归一化/有限性、片段序号唯一、已发布向量数及清空检查点/模型许可。按冻结评测 20 条问题比较 Top5 ID、原文和分数，容许 1e-5。
- 多场景旧文档保留在隔离库中，各场景使用独立知识库和新的文件路径，查询始终严格按 Token 限定。结果不可直接外推到其他硬件、模型或大规模索引。

详见 [Spec](../../specs/006-mixed-load-acceptance/spec.md) 和 [当前验收](../../specs/006-mixed-load-acceptance/acceptance.md)。

### 模型副本对照

为评估模型侧扩容，可单独启动第二个同权重 Rerank 服务，两个 Rerank 服务都使用相同的共享模型容量设置（例如 `WORKSPACE_RERANK_MAX_CONCURRENCY=2`），并通过内部负载均衡地址提供服务。运行相同的应用 4 副本场景时，可重复传递 `--rerank-pid`，用 `--scenes app-4 --label-prefix rerank2-` 在另一个结果目录进行对照。模型许可检查按本次实际配置的全局上限执行。此组和固定单模型容量的应用扩容矩阵分开报告。

矩阵结束后生成 CSV 和可选图表：

```bash
backend/.venv/bin/python backend/benchmarks/report.py /path/to/evidence-directory --plot
```

图表需安装 matplotlib；CSV 和详细 JSON 汇总只使用标准库及工作台已有依赖。
