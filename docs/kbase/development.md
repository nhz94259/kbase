# 本地开发启动和验证

生产运行、独立服务启动与扩容请使用 [分布式部署](distributed-deployment.md)。以下命令适用于独立开发及测试环境。


在仓库根目录执行：

```bash
uv sync --project backend --python 3.10
(cd web && npm install && npm run build:workspace)
backend/.venv/bin/python -m uvicorn knowledge_workspace.app:app --app-dir backend --host 127.0.0.1 --port 9380
```

访问 [KBase](http://127.0.0.1:9380/knowledge-workspace)。默认使用已有数据目录 `.cache/python-knowledge-workspace/`。
更多启动选项及历史验收记录见 [quickstart.md](../../specs/002-python-knowledge-recall-service/quickstart.md)。

```bash
cd backend
WORKSPACE_MODEL_LOCAL_ONLY=1 WORKSPACE_RUN_MODEL_TESTS=1 .venv/bin/python -m pytest -q
```
