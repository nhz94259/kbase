# Validation

从 backend 运行 WORKSPACE_MODEL_LOCAL_ONLY=1 WORKSPACE_RUN_MODEL_TESTS=1 .venv/bin/python -m pytest -q。验证容量、过期领取、自动重试、检查点、更新发布及权限，然后在主库隔离副本上复跑 20 条固定售后查询。记录所有结果于验收报告。
