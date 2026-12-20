# 发布与复验

1. 检查现有 PostgreSQL、模型服务、共享文件卷及网关状态，保存数据库备份与文件快照。保留原镜像及容器。
2. 为当前目标平台独立构建候选应用与模型镜像。Apple Silicon 采用 arm64。

```bash
docker build --platform linux/arm64 --build-arg TARGETARCH=arm64 --target kbase-production -t kbase-go:cleanup-release .
docker build --platform linux/arm64 -f backend/deploy/Dockerfile -t kbase-models:distributed .
```

3. 将正式数据备份恢复到隔离数据库，复制文件目录，配置两应用副本与独立模型服务。测试环境的数据库、内部 RPC 凭据及文件目录由私有环境提供。
4. 运行集成及固定召回/混合负载验收。

```bash
bash build.sh --test-integration-go ./backend/kbase/tests ./backend/kbase/ingestion
PYTHONPATH=backend backend/.venv/bin/python -m pytest backend/tests -q
```

混合场景使用 `backend/benchmarks/mixed_load.py`，输入固定评测集、隔离网关、2 个副本、128 份文档、16 路上传及 4 路在线查询。见 [混合负载说明](../../backend/benchmarks/README.md)。

5. 通过健康检查及真实业务验证后，逐个摘除、替换、恢复正式网关的应用上游。保留原容器，确保可于原端口恢复。正式入口保持 9380。
6. 复核两个副本、模型 API、正式数据数量、页面，并使用 4 路并发复验 20 个固定问题。验收完成后提交。
