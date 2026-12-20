# 模型 Provider 接口


接口定义见 [contracts.py](../../backend/knowledge_workspace/algorithms/providers/contracts.py)。
实现相应 Protocol 后，可以给 `ModelService(embedding_provider=..., reranking_provider=...)`
分别传入自定义 Provider，实现模型服务的独立扩展。

| 接口 | 输入 | 输出 |
|---|---|---|
| `EmbeddingProvider.embed_documents` | `list[str]` 文本 | `np.ndarray`，形状 (N, D) |
| `EmbeddingProvider.embed_query` | `str` 查询 | `np.ndarray`，形状 (D,) |
| `RerankingProvider.score` | `str` 查询和 `list[str]` 候选 | `np.ndarray`，形状 (N,)，越大越相关 |

两种 Provider 均需提供 `name`、`mode`、`loaded` 属性。向量/分数须为有限数值，按输入顺序对应；向量模型的文档及查询向量须处于同一空间。KBase 负责向量归一化、校验与排序。

内置适配器支持本地权重和兼容 HTTP 的独立外部模型接口，通过环境变量选择。

| 变量 | 默认值及用途 |
|---|---|
| `WORKSPACE_EMBEDDING_MODEL` | `BAAI/bge-small-zh-v1.5` |
| `WORKSPACE_EMBEDDING_URL` | 空表示本地。配置兼容服务的完整 `/embeddings` 地址或其基础 URL。 |
| `WORKSPACE_EMBEDDING_API_KEY` | 向量服务 Bearer Key |
| `WORKSPACE_EMBEDDING_BATCH_SIZE` | 10，远程 Embedding 每批文本数量 |
| `WORKSPACE_EMBEDDING_QUERY_PREFIX` | 默认中文 BGE 检索指令，按配置模型调整。其他模型默认空。 |
| `WORKSPACE_RERANK_MODEL` | `BAAI/bge-reranker-base` |
| `WORKSPACE_RERANK_URL` | 空表示本地。配置兼容服务的完整 `/rerank` 地址或其基础 URL。 |
| `WORKSPACE_RERANK_API_KEY` | 重排服务 Bearer Key |
| `WORKSPACE_MODEL_DEVICE` | cpu，本地模型设备 |
| `WORKSPACE_MODEL_THREADS` | 2，本地 PyTorch 推理线程数 |
| `WORKSPACE_MODEL_CACHE` | 本地 Hugging Face 缓存 |
| `WORKSPACE_MODEL_LOCAL_ONLY` | false，设为 true 仅使用本地权重 |

外部 Embedding 请求和响应约定（OpenAI 兼容格式）：

```json
{"model":"text-embedding-v4","input":["片段 A","片段 B"]}
```

```json
{"data":[{"index":0,"embedding":[0.12,0.34]},{"index":1,"embedding":[0.56,0.78]}]}
```

外部 Reranking 请求和响应约定：

```json
{"model":"BAAI/bge-reranker-v2-m3","query":"退款什么时候到账","documents":["片段 A","片段 B"],"top_n":2}
```

```json
{"results":[{"index":1,"relevance_score":0.92},{"index":0,"relevance_score":0.15}]}
```

例如千问 Embedding 和独立部署的 BGE-Reranker-v2-M3 可以通过各自的兼容 HTTP 服务接入。模型名称与 URL 按服务实际提供的配置填写。如服务使用不同协议，实现对应 Provider 即可。切换向量模型或改变向量空间后，需要重新解析并索引已有文档。仅切换重排序模型无需重建向量。当前本机仍使用已缓存的默认 BGE 模型。

模型并发、请求频率、等待超时、重试及索引模型版本参数见 [向量化任务调度](embedding-jobs.md)。
