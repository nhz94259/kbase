# Contracts

保留现有 Python FastAPI OpenAPI 路径和 JSON 响应 `{code,data,message}`。Query:
POST /api/v1/knowledge-workspace/teams/{team_id}/query
Bearer 单库 Token，dataset_ids 必须恰好一个，query 长度 1–500，top_k 1–50。结果 rank、chunk_id、document_id/name、library_id/name、snippet、score、page/positions/image_refs。

内部模型 RPC 继续遵循 backend/knowledge_workspace/services/model_client.py 和 model_api.py 的认证、请求体、响应合同。在线评测须与 Query 复用排序实现。

其他接口以 backend/knowledge_workspace 下的 router 和 web 的 service 调用为验收合同，401/403/404/409/422 及未授权资源行为保持。
