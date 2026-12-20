# 通用 Query API


应用层与在线评测共用 `search/service.py`。调用通用 Query 不写入评测历史。
外部 Query 必须使用目标知识库专属的 API Token，显式指定所属团队及唯一知识库。在线评测采用工作台登录会话和成员权限，支持按多个已授权知识库评测。

在目标知识库左上角「… → API Token 管理」创建命名 Token，可选择 30、90、365 天或永不过期。完整 Token 仅在创建后显示一次，列表显示脱敏标识、有效期及状态。团队管理员和有对应知识库管理权限的成员可创建、查看和撤销。服务端仅保存哈希，撤销和过期立即阻止后续查询。

```bash
curl -X POST "http://127.0.0.1:9380/api/v1/knowledge-workspace/teams/$TEAM_ID/query" \
  -H "Authorization: Bearer $LIBRARY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"退货后什么时候退款？","dataset_ids":["library-id"],"top_k":5}'
```

返回格式示例（ID、名称及内容为示例）：

```json
{
  "code": 0,
  "message": "成功",
  "data": {
    "query": "退货后什么时候退款？",
    "team_id": "team-id",
    "libraries": [{"id": "library-id", "name": "售后知识库"}],
    "top_k": 5,
    "results": [{
      "rank": 1,
      "chunk_id": "chunk-id",
      "document_id": "document-id",
      "document_name": "退款说明.md",
      "library_id": "library-id",
      "library_name": "售后知识库",
      "snippet": "退款处理时间说明……",
      "score": 0.95
    }]
  }
}
```

带图命中可附加 `page`、`positions`、`image_refs`、`image_id`、`image`（图片说明）。
分数为当前重排序模型的原始相关性输出，具体范围取决于 Provider。查询范围必须显式指定，结果数可能少于 Top K。接口在返回前再次验证 Token 和命中文档范围。请求未提供知识库 Token、Token 无效、过期或撤销时返回 401；使用其他知识库或团队的 Token 返回 403；一次请求选择多个库返回 400。知识库 Token 仅允许 Query 和同库图片读取。可通过 [OpenAPI](http://127.0.0.1:9380/docs) 查看请求结构。


## 管理接口

以下接口使用管理员登录会话，路径前缀为 `/api/v1/knowledge-workspace/teams/{team_id}/libraries/{library_id}`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/tokens` | 返回脱敏 Token 列表 |
| POST | `/tokens` | `{"name":"客服应用","expires_in_days":90}`，创建并一次性返回 `token`。有效期为 30、90、365 或 null（永不过期） |
| DELETE | `/tokens/{token_id}` | 撤销，立即停止授权 |

外部应用读取 Query 返回的关联图片时使用同一个知识库 Token。

```bash
curl "http://127.0.0.1:9380/api/v1/knowledge-workspace/images/$IMAGE_ID" \
  -H "Authorization: Bearer $LIBRARY_TOKEN"
```
