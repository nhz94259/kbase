# 算法链路

```mermaid
flowchart TD
    A[原始文档] --> B[解析 / OCR]
    B --> C[文本分块与图片位置]
    C --> D[Embedding Provider]
    D --> E[归一化向量与片段入库]
    Q[Query] --> S[团队 / 知识库权限过滤]
    E --> S
    S --> V[查询向量与余弦相似度召回]
    S --> T[BM25 关键词召回]
    V --> R[RRF 初排序]
    T --> R
    R --> F[Reranking Provider 相关性评分]
    F --> O[Top K 命中片段、来源、分数、图片位置]
```

| 阶段 | KBase 中的实现 |
|---|---|
| 分块 | `app/kbase/ingestion/worker.go`。按解析文本块切分，最大 420 字符，重叠 60 字符，尽量保留句界；关联页号和图片位置。 |
| 向量化 | `app/kbase/algorithms/models.go` 和独立模型服务。调用独立模型生成文档和查询向量，验证维度、有限值与 L2 归一化。 |
| 稀疏召回 | `app/kbase/algorithms/retrieval.go`。自有 BM25 实现，中文单字与相邻双字、ASCII 单词及编号分词。每次查询按已授权范围计算词频及得分。 |
| 稠密召回 | `app/kbase/search/search.go` 和 `app/kbase/algorithms/retrieval.go`。在授权范围内使用 pgvector 精确负内积计算相似度，对可能影响 Top 50 的候选按原 Go float32 累加复算，保留稳定候选顺序。 |
| 初排序 | `app/kbase/algorithms/retrieval.go`。RRF 按各路排名累计 `1/(60+rank)`，合并为最多 50 个候选。 |
| 重排序 | `app/kbase/algorithms/retrieval.go`、`models.go`。调用 Reranking Provider 对 query 与候选片段逐对评分，按分数降序返回 Top K（默认 5，最多 50）。 |
| 结果组装 | `app/kbase/search/search.go`。附加原文、文档及知识库标识、页码、图片引用并验证授权。 |

BM25、余弦召回、RRF、候选筛选及最终排序由本服务执行。Embedding 生成语义表示，Reranker 计算精细相关性，均使用已训练的模型。当前使用 PostgreSQL 原生 pgvector 存储已发布向量，在授权范围内精确扫描。数据库向 Go 返回正文与标量相似度，只有候选的边界精度复算需要回读向量。关键词通路目前针对中文与 ASCII 英文，韩文语义召回取决于所配置的多语言模型。当前没有相关性阈值、ANN 向量索引或学习式融合权重。

[召回质量回归基线](retrieval-regression.md) 记录结构调整前后同一评测集的实际结果。
