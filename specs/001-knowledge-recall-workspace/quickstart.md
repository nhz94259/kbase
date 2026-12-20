# Quickstart and validation

1. Prepare the Go version from go.mod and native dependencies with
   `uv run tools/scripts/download_dev_deps.py`.
2. Configure and start the RAGFlow dependencies per internal/development.md and docker/README.md.
   Build using `bash build.sh --go`, run the resulting server help command, then start the server
   with the local service configuration. Apply migrations using the supported server migration path.
3. In web, run `npm ci` and `npm run dev`; open http://127.0.0.1:9222/knowledge-workspace after
   login with a normal RAGFlow user. Create a team and configure embedding/rerank providers for it.
4. Create two libraries. Add a registered editor and reader; using independent browser sessions,
   verify the editor can import and the reader cannot modify content or membership. Another team
   must not access those libraries.
5. Upload two real supported files and one unsupported file, including a folder selection. Observe
   actual transfer, processing and failure. Verify successful indexed files in the library.
6. Evaluate five representative queries using selected libraries. Confirm order, actual scores,
   source and available image positions; save a record, reload and reopen it. Verify queries never
   return unselected datasets. Record the top-five hit count and model configuration.
7. Run targeted tests via `bash build.sh --test ./internal/permission/... ./internal/handler/... ./internal/migration/...`,
   plus frontend `npm run type-check` and touched-file lint. Capture updated screenshots separately
   from the user-confirmed stage-one reference images. Report unavailable dependencies explicitly.

## 本次本地验证（2026-12-18）

在 macOS ARM64 主机从官方 Go 1.27.4 工具链构建了 OSS server，验证了 `--help`，通过
`build.sh --test` 定向权限、团队处理器、文档库、评测检查；迁移在真实服务启动时执行成功。前端 type-check、定向 lint/format 以及路由与导航 58 项测试通过。前端开发服务
http://127.0.0.1:9222/knowledge-workspace 使用真实后台 http://127.0.0.1:9380。
本地 Docker project 为 `ragflow-knowledge-workspace`，MySQL、Elasticsearch、MinIO、
Kvrocks、NATS 健康。模型通过实际预训练模型的 loopback 服务验证，embedding 为
BAAI/bge-small-zh-v1.5 (512 维)，rerank 为 BAAI/bge-reranker-base。

- 注册四个独立验证账号，通过工作台创建三个命名团队。产品团队有三个库，
  运营团队有两个库。浏览器切换和刷新验证通过。
- 为产品团队通过真实成员界面加入编辑、只读账号。通过实际服务验证只读成员不能
  创建库、管理成员和启动解析，非成员不能访问其他团队文档库和文档列表。
  管理员降级编辑后写操作被拒绝，再恢复原角色。
- 通过实际文件夹选择导入 TXT、PDF、Markdown 三份文件，均完成解析、向量化和
  索引，一份 EXE 不支持文件显示失败。编辑账号通过多文件选择实际导入 TXT、CSV
  两份文件，完成索引并可由团队成员查看。
- 产品团队使用两种真实模型发起评测并保存、刷新回看；只读账号可查询授权库。
  真实 PDF 召回片段返回关联图片和第一页位置。超范围检索被拒绝。
- 对五个有已知相关文档的验证问题，多库范围内实际返回的前五结果中，
  五个问题都命中预期文档的片段。该结果仅来自本次小型验证语料。
- 阶段二实拍截图存于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage2-real/`，
  阶段一确认图仍在原目录。

### 本机重试/启动

本次本地专用配置及验证账户信息保存在 Git 忽略的
`.cache/knowledge-workspace-live/`，不要将其中的凭据提交到项目。
Docker Compose 使用 `compose.local.yml` 覆盖文件和独立 project 名称。
本地测试模型脚本分别为 `embedding-provider.py` 与 `rerank-provider.py`，
运行时只提供模型推理服务，RAGFlow 服务端仍使用 Go。部署到正常环境可替换为
已有受支持的模型提供者。验证语料及模型缓存也保留在本地忽略目录。

```sh
docker compose --project-directory docker -p ragflow-knowledge-workspace \
  -f docker/docker-compose-base.yml -f .cache/knowledge-workspace-live/compose.local.yml \
  up -d mysql minio kvrocks nats es01
RAGFLOW_CONF_DIR="$PWD/conf" DOC_ENGINE=elasticsearch DB_TYPE=mysql STORAGE_IMPL=MINIO \
  bin/ragflow_server --config .cache/knowledge-workspace-live/service_conf.yaml
# 新终端
cd web && npm run dev -- --host 127.0.0.1
```

个人/团队模型按已有模型提供者配置，命名团队的拥有者可从工作台左下角
「团队模型配置」打开独立的模型设置。已有库若尚未绑定向量模型，首次提交解析时
会检查并绑定有效的团队默认模型。

本地启用了两个临时预训练模型推理服务（端口 11435/11436）。需要重新运行时，可使用
已安装 torch、transformers、FastAPI、uvicorn 的 Python 环境启动上面的独立模型脚本，
或者在原生模型配置界面使用实际模型服务。模型权重会由 Hugging Face 下载缓存。
模型服务重启示例（分别在两个终端中运行）：

```sh
HF_HOME="$PWD/.cache/knowledge-workspace-live/hf" python3 .cache/knowledge-workspace-live/embedding-provider.py
HF_HOME="$PWD/.cache/knowledge-workspace-live/hf" python3 .cache/knowledge-workspace-live/rerank-provider.py
```

当前浏览器访问需登录已有验收账号或注册新账号，验收账号位于
`.cache/knowledge-workspace-live/demo-accounts.json`。

### 仍有限制

- 真实生产语料及大规模召回准确率、负载性能需进一步测量。本次五个验证问题、五份
  文档的结果不能作为生产整体指标。
- PDF 命中图片位置可展示；文档库级别的图文总数尚无原生聚合计数接口，界面明确显示
  未统计。实际文件夹导入保留安全处理后的目录；非 ASCII 路径由现有文件路径清洗处理。
- macOS 14.6.1 上独立 desktop 构建因 Infinity 嵌入式静态库需要更新的 libc++ ABI
  链接符号而失败。默认 OSS server 构建、启动和本机完整业务验证均通过。
