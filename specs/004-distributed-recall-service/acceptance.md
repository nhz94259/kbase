# 分布式服务验收报告

**结论：PASS（既定的分布式角色、共享 PostgreSQL、独立进程与容器交付范围）**

## 自动化与部署验收

执行 `WORKSPACE_MODEL_LOCAL_ONLY=1 WORKSPACE_RUN_MODEL_TESTS=1 WORKSPACE_TEST_DATABASE_URL=… .venv/bin/python -m pytest -q --tb=short`，实际结果 **52 passed**，包括上一阶段 46 项及 6 项新增真实 PostgreSQL 综合测试。新增测试使用独立数据库并清理测试数据。测试文件 `backend/tests/test_distributed.py`。

| 场景 | 可验证结果 | 状态 |
|---|---|---|
| 共享数据、权限与独立角色 | 两个 API 使用同一账号和库；外部 Token 不具有文档权限；API 不承载 Query，Search 不承载文档管理 | PASS |
| 独立阶段和多进程任务 | 两个 parser 子进程持久交接 6 篇文档；暂停 embedding 时保留解析产物、无片段；两个 embedding 子进程完成 6 篇、无重复片段 | PASS |
| 进程退出恢复 | 强制终止已领取任务的 parser，过期租约由其他进程恢复，再由独立 embedding 进程发布 | PASS |
| 跨实例模型调度 | 两个数据库连接上的模型许可、在线优先、过期许可与共享请求速率测试通过；两个真实 Embedding 网关并发 4 次真实推理，观测全局许可峰值 1 | PASS |
| 模型接口凭据 | 未携带内部凭据拒绝，模型身份不匹配拒绝，Embedding/Rerank 角色接口独立 | PASS |
| 跨实例协同 | 两个 PostgreSQL 协作实例共享 CRDT 更新、发布、在线成员及断开清理；另用两个实际独立进程执行跨实例协作及 Nginx WebSocket 连接 | PASS |
| 迁移 | SQLite 到空 PostgreSQL 复制，验证原始向量字节和 ID；非空目标拒绝覆盖 | PASS |
| 真实分布式索引 | 灰度环境使用两个实际 API 进程上传 6 篇，两个实际解析与两个实际 Embedding Worker 处理，两个实际 Embedding 模型服务，独立 Search 查询成功 | PASS |
| 入口和故障切换 | 停止主服务的一台 Search 副本，Nginx 连续 6 次读取 20 条历史评测均成功；恢复该副本 | PASS |
| 容器 | 构建 `kbase-python:distributed` 成功，Compose 配置校验通过；API 容器健康且读取真实 PostgreSQL；Embedding 容器用真实 BGE 权重生成 512 维单位向量 | PASS |
| 浏览器 | 主服务 9380 登陆、78 篇可召回文档和实时队列、历史 20 条评测正常加载 | PASS |

## 真实召回回归

以已索引 78 篇京东售后文档的 SQLite 快照迁移到独立 PostgreSQL，原始片段和向量字节完全保留。分别运行两个实际 Search 进程，交替使用当前独立 Embedding、Rerank 模型服务通过真实 HTTP 推理。固定 20 条查询的 Top 5 共 100 个片段 ID、顺序、正文与相关评分一模一样，最大绝对分差 0.0。

| 指标 | 原基线 | 分布式后 |
|---|---:|---:|
| Top 1 | 18/20 (90%) | 18/20 (90%) |
| Top 5 | 20/20 (100%) | 20/20 (100%) |
| MRR@5 | 0.9417 | 0.9417 |
| 完全一致的 Top 5 | — | 20/20 |
| 最大相关分差 | — | 0.0 |

逐题结果保存在本机 `.cache/python-knowledge-workspace/distributed/distributed-retrieval-regression.json`。

## 主服务部署与数据

- 主服务使用 PostgreSQL 16、Nginx 统一入口 http://127.0.0.1:9380/knowledge-workspace，实际 12 个独立 Python 服务/Worker 进程。
- API 2、Search 2、Collaboration 2、Parser 2、Embedding Worker 2、Embedding model 1、Rerank model 1。
- 主库原 83 篇文档及全部 83 个向量片段字节保持一致，31 条评测（23 条已保存）保留；京东售后库 78 篇全部已索引，20 条已保存评测保留。
- 原 SQLite 及迁移快照 `.cache/python-knowledge-workspace/workspace-before-distributed-v12.sqlite3` 保留，原件和图片继续使用原数据目录。无主库测试文档或 Token 创建操作。
- 私有服务配置位于本机缓存且未纳入 Git。用户可按 docs/kbase/distributed-deployment.md 重建独立服务或 Compose 部署。

截图 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage31-distributed/`：
- 01-分布式服务知识库与任务队列.png
- 02-分布式检索服务历史评测.png

## 部署边界

实际主机运行跨进程分布式角色，PostgreSQL 与 Nginx 为容器；镜像构建、容器 API、真实容器 Embedding 推理均已验证。完整 Compose 全角色组合未在本机再次启动，以免影响已验证的主服务。生产多主机部署需要 RWX 共享持久卷、PostgreSQL 高可用与私有网络；暂未在多台物理机/Kubernetes 环境演练。保持精确向量检索和原算法，元数据短写事务仍序列化，后续高并发容量按真实负载压测。容器跨平台完整 20 条模型分数回归未执行；现有真实主服务采用此前相同模型环境，分布式 HTTP 链路 20 条全量回归已通过。
