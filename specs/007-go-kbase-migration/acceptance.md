# 本地 Go 迁移首轮验收

后续工作已完成本地验收并切换正式入口，见 [最终验收报告](acceptance-final.md)。

日期：2026-12-20。分支：`codex/go-kbase-migration`。实测使用原 v12 PostgreSQL 数据库的隔离副本和独立文件目录。正式 Python 服务仍可访问，Go 验收环境由两份应用副本运行。

## 本地模型

| 模型服务 | 模型 | 本地端口 |
|---|---|---:|
| Embedding | BAAI/bge-small-zh-v1.5 | 9423 |
| Rerank | BAAI/bge-reranker-base | 9424 |
| Chat | Qwen2.5-1.5B-Instruct Q4_K_M（GGUF，llama.cpp b13545） | 9425 |

Chat 服务由本机 llama.cpp 加载约 1 GB 的 GGUF 文件，使用 Metal，OpenAI 兼容 API 地址为 `http://127.0.0.1:9425/v1`。模型别名 `qwen2.5-1.5b-instruct`。本轮真实调用本地模型测试功能闭环，生成质量尚无独立评估数据集。Embedding 和 Rerank 的原始权重及 RPC 沿用 006 的配置。

## 功能验收

- Go 应用编译成功，现有 PostgreSQL v12 数据正常读取。空 PostgreSQL 数据库初始化并创建管理员成功。
- 原京东售后库 78 篇文档、现有评测历史 20 条正常展示，原始来源链接核验通过。
- 真实 20 条固定基准的 100 个 Top5 结果，命中 ID、顺序和原文与原服务一致，分数最大绝对误差为 0。沿用原 Top1 90%、Top3/Top5 100%、MRR@5 0.9417。
- Go 集成包 22 个测试项通过，包含团队与库角色、会话、Token、跨团队 Agent/Memory/数据源/编译、MCP 作用域、真实 PDF 图片入库及检索、原件图片权限。PDF 图片最初解析未保留内嵌位置，修复后另行回归通过，查询响应包含第一页及边界位置，其他库 Token 无权下载。
- RAGFlow PDFium 图片区域单元测试、Go KBase 算法和索引单元包通过。模型 RPC 区分可重试与终止错误，保留 Retry-After 和向量维度校验。
- 双 Yjs 客户端经 9477/9478 两个应用副本同时编辑，在线成员、对方光标、CRDT 合并与发布成功。
- 原生解析实际验证了 PDF、DOCX、XLSX、PPTX 和 PNG。
- RSS/Atom 本地源实际同步两篇文档，重复同步两篇识别为无变更。
- MCP 原生 Streamable HTTP 成功初始化，工具列表、授权库检索与其他库拒绝均通过。
- 本地 Qwen 真实生成 Agent 答案及 5 个来源，Memory 提取 1 个事实及召回 1 条；五种原生知识编译均返回实际产物。

| 知识编译 | 产物数 | 耗时（秒） |
|---|---:|---:|
| 知识图谱 | 7 | 51.166 |
| 知识树 | 5 | 8.220 |
| 页面索引 | 4 | 9.755 |
| 思维导图 | 23 | 10.705 |
| Wiki | 16 | 26.324 |

## 同条件混合负载

两模型并发许可上限各 1，沿用 006 混合负载数据及断言。模型服务在宿主机独立运行。本机仅一次矩阵实测。

| 应用副本 | 文档 | 查询并发 | 上传篇/秒 | 索引篇/秒 | Query QPS | P50 / P95 / P99 秒 |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 128 | 4 | 207.79 | 5.04 | 0.190 | 20.86 / 24.45 / 24.61 |
| 2 | 128 | 4 | 225.40 | 5.74 | 0.178 | 20.91 / 31.88 / 32.39 |
| 4 | 128 | 4 | 155.18 | 5.49 | 0.194 | 20.78 / 21.79 / 22.87 |
| 4（突发） | 256 | 8 | 219.79 | 5.37 | 0.193 | 42.68 / 45.26 / 45.68 |

- 640/640 文档发布，1280/1280 向量有效，文件哈希、修订号、片段序号和完整性检查成功。
- 96/96 查询成功，96/96 质量通过，80/80 固定基准问题完全一致，共 400 个 Top5 命中，最大分差 0。
- 全部场景结束时队列清空，没有残留解析产物、向量检查点、模型等待者或许可。
- 相较 006 Python 实测，上传和索引吞吐提升，在线吞吐仍约 0.18–0.19 QPS。P95 存在波动，2 副本时高于原基线。本机固定模型容量仍限制在线响应。

## 仍待完成的验收

当前通过了本地真实模型、核心 API、图片、协同、UI 和混合压测，尚未完成全量生产迁移门槛。原 58 项 Python 测试未逐项在 Go 下建立等价验收；Agent 已复用原生 Harness 检索工具，尚未集成完整可视化工作流；同步目前支持 RSS/Atom，其他连接器及定时同步待接入；Memory 当前支持团队记忆写入、事实提取和召回。Linux 镜像配置已校验，尚未实际构建镜像并运行验证。

原生上游旋转字形测试 `TestExtractCharsRotatedGlyphs` 在当前 macOS 本地 PDFium 依赖下失败，对未修改源码复测也失败。扩大到上游 native integration 还遇到本机缺少 `flock` 的测试数据下载依赖。KBase 独立 Go 集成包使用 `--test-integration-go` 成功，图片区域测试成功。

## 入口与证据

- Go 预览：<http://127.0.0.1:9477/knowledge-workspace>。
- 原正式服务：<http://127.0.0.1:9380/knowledge-workspace>。
- [混合负载原始汇总](results/mixed-load.json)
- [召回固定基准](results/quality.json)
- [Go API 集成测试日志](results/api-integration.log)
- [本地模型功能验收](results/local-feature-cases.json)
- [知识编译输出数量](results/local-compilation.log)
- [跨副本协同实测](results/collaboration.json)
- 截图目录：`/Users/nahongze/Documents/code/ragflow-ui-shots/stage33-go-migration/`。

正式服务切换以及清理原 Python 业务模块仍待全量验收完成。独立模型服务保留 Python 部署。
