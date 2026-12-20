# 58 项历史回归与 Go 验收对照

[原用例清单](results/stage34/python-case-inventory.txt) 和 [原 Python 运行结果](results/stage34/python-regression.log) 保留了全部 58 个参数化用例。这次实际运行通过 58/58。历史 Python 内部单元测试与独立模型服务测试继续有效，Go 业务入口使用对应的外部 API、原生 Go 单元测试、真实 PostgreSQL、跨进程故障注入和混合负载验收。没有把 Python 旧应用的测试成功计为 Go API 测试成功。

| 历史测试域 | 对应 Go 证据 |
|---|---|
| 账号、密码、会话哈希、过期和登出 | `TestSessionHashExpiryAndAccountNormalization`、`TestTeamIsolationAcrossReplicas`；真实 PostgreSQL 校验 PBKDF2 和会话哈希 |
| 成员、库角色、团队隔离、公开注册关闭、团队库名称和统计 | Go API 集成与库目录及评测验收；已有 83 篇文档、78 篇 JD 文档及历史界面统计正常 |
| SQLite 旧账号/schema 升级及迁移 | 原迁移 CLI 58 项回归中的历史版本验证；实际 v12 快照导入新 PostgreSQL，83 个 chunk ID、向量原字节、维度与模型完全保留；五组正式压测使用该迁移副本 |
| 应用副本、失效租约、后台任务阶段、重复导入 | Go 真实多副本混压、`TestKilledApplicationContinuesOnAnotherReplica`、`TestExpiredLeaseAndConcurrentHeartbeat`、文件重复及替换用例 |
| 模型许可、优先级、节流与独立模型接口 | 两个独立模型服务代码沿用，原 Python 模型与容量测试通过；Go HTTP client 错误分类、真实模型 RPC 和质量矩阵 |
| 重试、失败后手工重新索引、向量检查点和延迟任务不阻塞 | `TestRetryCheckpointAndAtomicRevision`、`TestDelayedRetryDoesNotBlockNextDocument`、`TestModelIdentityRebuild`、`TestModelFailureClassification`；非法向量拒绝、旧版本向量保留、手工重试与新版本发布 |
| 索引查询并发更新 | `TestQueryRejectsChangedPublishedRevision` 在真实 PostgreSQL 与受控外部模型接口下验证 409 |
| 在线评测、BM25/dense/RRF、原真实排序模型 | 算法单元测试、`TestDocumentReplacementDirectoryAndEvaluation`、116 请求混压、固定 20 题 Top5 命中/顺序/原文/分数对照 |
| PDF/OCR、Office 图片、CSV 和文本编码、文档夹目录移动、批量导入 | `TestPDFImageRecallAndTokenScope`、PDFium 区域测试、Office 三类真实内嵌图像及文本、Go 分块/CSV 单元、目录移动和文件替换验收 |
| 协同、评论点赞、角色变更、原件下载 | 真实双 Yjs 客户端跨两副本的 Markdown 与导入 TXT 合并/发布/原件验证；Go 讨论及库角色回归 |
| 负载计量工具与模型 Provider | 保留原 Python 自动化用例，使用相同压测脚本和实际模型跑完整五组矩阵 |

新增 Agent Graph 工作流、Memory 修改与删除、MCP、RSS/REST API 及定时同步、浏览器独立导航也已增设实际 Go 用例。

说明：原 Python 的内部线程池拓扑、SQLite 本地业务服务内部测试与 Go 的部署结构不同，已使用持久队列行为与进程级故障恢复验证对应功能。外部服务连接器使用 RAGFlow 原生注册表与原生连接器单元测试；第三方服务凭据未提供的连接器没有进行真实供应商认证。
