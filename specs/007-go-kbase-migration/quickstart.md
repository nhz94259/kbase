# Quickstart

在隔离 PostgreSQL v12 副本与测试文件目录上启动 Go 应用，沿用 WORKSPACE_DATABASE_URL、WORKSPACE_DATA_DIR、WORKSPACE_INTERNAL_TOKEN、WORKSPACE_EMBEDDING_SERVICE_URL、WORKSPACE_RERANK_SERVICE_URL 等现有模型配置。通过 `bash build.sh --test ./backend/kbase/...` 检查 Go 包。对照 docs/kbase/retrieval-regression.md 的冻结样本和 specs/006-mixed-load-acceptance/ 的混合负载场景。
