# K 知识平台运行与验收

## 启动

在项目根目录执行。当前本机已有 Python 3.10 环境及所需模型缓存。新环境先安装依赖。

```bash
uv sync --project backend --python 3.10
cd web
npm install
npm run build:workspace
cd ..
backend/.venv/bin/python -m uvicorn knowledge_workspace.app:app --app-dir backend --host 127.0.0.1 --port 9380
```

构建完成后，仅启动 Python 服务即可访问 [K 知识平台](http://127.0.0.1:9380/knowledge-workspace)。
[OpenAPI 文档](http://127.0.0.1:9380/docs) 和 [健康检查](http://127.0.0.1:9380/health) 同样由 Python 提供。

前端开发时，保持 Python 服务运行，并在另一个终端执行。

```bash
cd web
npm run dev:workspace -- --host 127.0.0.1 --port 9222 --strictPort
```

访问 [开发版工作台](http://127.0.0.1:9222/knowledge-workspace)，使用管理员创建的成员账号登录。本次验证账号保存在本机
`.cache/python-knowledge-workspace/demo-accounts.json`，该文件仅用于演示。工作台默认浅色，支持切换主题。

## 成员账号

登录页仅提供账号登录，账号不要求邮箱格式。工作台主导航使用知识库、在线评测两个图标，悬停显示名称。管理员点击左下角团队入口，进入「成员与权限 → 添加成员」，选择「新建成员账号」，输入姓名、账号、初始密码并分配团队角色。已有账号可直接加入其他团队。

全新空数据目录的首个账号由服务管理员从本机终端初始化：

```bash
cd backend
.venv/bin/python -m knowledge_workspace.bootstrap --account admin --name 管理员
```

交互输入初始密码后，登录工作台创建团队。已有账号的数据目录自动升级，原账号标识和成员关系保留（已配置自定义账号的用户使用该账号），启动命令不需要重复初始化。

## 存储和模型

- 数据默认写入 `.cache/python-knowledge-workspace/`，可通过 `WORKSPACE_DATA_DIR` 指定目录。
  SQLite 数据库、上传文件、图片资源、向量以及评测历史均由 Python 服务持久化。
- 默认模型为 `BAAI/bge-small-zh-v1.5` 和 `BAAI/bge-reranker-base`；
  `WORKSPACE_MODEL_CACHE` 指定 Hugging Face 模型缓存，`WORKSPACE_MODEL_LOCAL_ONLY=true` 使用本地权重。
  此次本机复用 `.cache/knowledge-workspace-live/hf/` 的真实权重。
- 可设置 `WORKSPACE_EMBEDDING_MODEL`、`WORKSPACE_RERANK_MODEL`、`WORKSPACE_MODEL_DEVICE` 和
  `WORKSPACE_MODEL_THREADS`。远程模型使用 `WORKSPACE_EMBEDDING_URL`、`WORKSPACE_RERANK_URL` 和对应 API key，
  需返回兼容的向量或重排序结果。
- 当前是本地单实例工作队列和 SQLite 授权范围检索。支持现代 Office、PDF、文本、表格、HTML 及标准图片，
  单文件上限 100 MB。加密 PDF、旧版 Office 二进制、损坏文件和无法识别内容有明确失败状态。

## 验收记录（2026-12-18）

- Python 测试 14 项通过，包括普通账号登录、数据库升级、关闭公开注册、管理员创建成员、权限、真实文件格式解析、OCR、向量索引重建，以及真实 BGE 模型召回重排。
- 前端 TypeScript 类型检查、修改范围 Oxlint、workspace 生产构建均通过。
- 浏览器验证登录、创建团队与文档库、添加成员、切换团队、上传整个文件夹和多个文件、显示处理状态、查询、保存记录和刷新回看。
- 实际目录导入 3 成功 1 失败（不支持的 EXE），另外多文件导入 2 成功。已索引 5 个文件，PDF 保留 1 个真实图片资源及页位置。
- 只读账号可查看和评测；其创建库被拒绝，非成员无法读取团队或图片，编辑无法添加成员，指定文档库范围得到严格过滤。
- Python 单进程直接提供构建后的 UI，验证登录、团队导航及已保存评测记录加载成功。
- K 品牌及成员管理更新后，浏览器实际验证管理员新建成员、成员使用初始密码登录、编辑角色无法添加成员；公开注册接口已关闭。新截图保存于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage4-k/`。
- 五条已知相关的实际查询结果如下。样本集仅含五个已索引文档，结果用于本次功能验收。

| 验证查询 | 预期文档 | 实际排名 |
|---|---|---:|
| 设备安装与电源接线怎么操作 | 设备安装与接线指南.txt | 1 |
| 设备出现异常报警时应如何维护 | 设备维护保养.md | 1 |
| R200 可以在怎样的工作温度下运行 | 产品选型说明.txt | 1 |
| R100 额定功率和通信接口是什么 | 技术参数.csv | 1 |
| 正极 V+ 和负极 V- 的连接以及断电注意事项 | 设备电源接线示意.pdf | 2 |

首位命中 4/5，前五命中 5/5。第五条的图像资源也实际读取成功，非成员读取被拒。
测试前端截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage3-python/`。
独立 Python 服务启动后，原 Go 验证进程及其专用 Docker 容器均已停止（保留数据卷）。再次执行真实召回成功，旧数据与源码仍保留。

## 复验命令

```bash
cd backend
WORKSPACE_MODEL_LOCAL_ONLY=1 WORKSPACE_RUN_MODEL_TESTS=1 .venv/bin/python -m pytest -q
cd ../web
npm run type-check
npm run build:workspace
```

真实模型测试要求本地权重已准备好。本机在当前缓存下执行了全部测试。

## 2026-12-19 界面调整验收

- 图标侧栏、悬停名称、团队菜单、团队切换和新建、成员权限、模型查看、退出登录、文档列表、导入入口及实际在线召回均通过浏览器验证。
- 前端类型检查、Oxlint 与 workspace 构建均通过。最新截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage7-professional/`。

- K 品牌标志与全局主题配色已调整为深梅紫、石墨黑、暖灰，浅色及深色主题实测通过。品牌截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage8-brand/`。

## 知识库空间调整验收

- 知识库首页默认卡片布局，可切换列表、搜索、新建知识库。点击卡片进入带真实文件夹目录的知识库空间。
- 库内概览显示实际文档数、可召回文档数、向量化覆盖率及图片总数；文档可阅读解析正文、Markdown 和原始关联图片，支持下载原文件。导入和在线评测沿用现有 Python 服务。
- 浏览器验证卡片、列表、搜索、真实目录展开、阅读和原文下载、刷新恢复、库内导入和在线评测入口。最新截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage9-knowledge-space/`。

## 知识库目录与在线文档验收

- 参考语雀目录内新建分组、文档及逐层组织方式。库内目录右键菜单提供新建文档、分组、导入；右键根目录空白处、分组和文档，分别在根目录、分组下和文档同级创建。目录及各行的小型操作图标提供相同入口。
- 空分组持久保存。在线文档支持 Markdown 正文编辑、预览、原件下载和未保存离开提醒；保存后通过 Python 工作队列重新解析、向量化及索引。
- 浏览器实测根分组、嵌套分组、新建文档、预览、保存、刷新阅读和实际 BGE 召回，验证原账号及已有数据升级后继续可用。独立测试数据与主服务数据分开。
- 16 项 Python 测试（含真实模型、只读权限及并发修订）、前端类型检查、修改范围 Oxlint 和生产构建均通过。目录与文档截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage10-authoring/`。

## 库内阅读与编辑体验验收

- 目录采用紧凑的文件树，分组支持重命名、移动和继续创建子项，文档可移动到同库的任意分组；后端原子更新路径，并验证权限、重名和循环移动。
- 正文默认展示原文件内容，CSV、TSV、XLSX 按实际行列阅读，Markdown 提供文档大纲；PDF、DOCX 和常见图片提供原文件预览。超大文件以及其他格式可阅读解析预览并下载原文件。召回片段、索引状态和图片引用集中在「召回片段」入口。
- 在线 Markdown 文档可直接进行所见即所得编辑，提供标题、列表、引用、加粗、代码、表格和撤销/重做工具，支持源码和预览切换，保存后触发索引。
- 浏览器验证实际 CSV、文本、XLSX、DOCX 预览、PDF 预览入口、分组改名、移动文档、可视化编辑、源码切换、保存、刷新与文档大纲。16 项 Python 测试（含真实模型）、TypeScript 类型检查、Oxlint 和 workspace 构建通过。
- 最新截图保存于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage11-document-experience/`。

## 开源目录树和双层权限验收

- 目录采用 React Arborist 5.3.0（MIT）和 dnd-kit 实现虚拟化、键盘导航和拖拽。目录拖拽的跨组移动及同级排序通过单一 Python 事务保存，刷新后顺序不变。筛选或目录数据尚未加载完整时，可使用右键移动。
- 左下角集中团队切换、明暗主题和个人账号；个人账号菜单提供退出登录。文档原件从目录右键或行末操作菜单下载，授权的只读成员也可下载。
- 团队成员默认继承团队角色，团队管理员/所有者管理团队内所有库。知识库管理员在库内「成员与权限」设置知识库管理员、编辑、只读角色或添加独立知识库账号；独立账号只能进入被分享的库。知识库成员列表直接显示管理员、编辑、只读角色；独立成员可移出知识库。Python 即时校验角色变更及成员移除后的权限，评测历史也受权限范围约束。
- 实测跨组拖拽、同级排序、刷新持久化、右键真实下载、主题切换、成员添加、角色修改和仅共享知识库的可见范围。全量 Python 测试 17 项通过（含真实模型），前端类型检查、修改范围 Oxlint 和 workspace 构建通过。
- 数据库已升级至版本 6；升级前的 SQLite 备份位于项目缓存目录。最新截图保存于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage13-open-source-permissions/`。

## 在线协同写作

- 进入知识库，右键目录创建在线文档或打开已有在线文档并点击编辑。邀请具备管理员或编辑权限的成员同时打开同一文档，即可看到在线成员和同步状态。可视化编辑与 Markdown 源码共享一份草稿，已同步的修改会在重新进入编辑时恢复。
- 点击保存提交共享草稿，阅读页与原文件使用正式版本，现有 Python 工作队列重新解析、向量化、索引。只读成员仅能读取已保存版本。暂未实现行内评论、历史版本回滚与导入的 Office 文件共同编辑。
- 数据库升级至版本 7。协同连接由单实例 Python 服务处理，未确认的网络断开修改在当前编辑会话中保留并重连同步。
- 实际使用两个独立 Chrome 会话验证并发文本合并、可视化实时输入、保存和新会话恢复共享草稿。相关截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage15-collaboration/`。

## 文档空间阅读与管理

- 点击知识库进入目录式首页，可查看真实库描述、文档与索引统计及分组目录。左侧小型新建入口、右键、搜索（⌘/Ctrl+J）、当前文档定位、目录展开折叠及拖拽均可实际操作。文档管理及成员权限放在知识库操作菜单中，首页亦提供文档管理入口。
- 阅读页提供代码块行号、复制、折叠及大纲跳转，分享链接可在登录之后定位授权知识库和文档。评论、点赞真实持久化；只读成员可以查看讨论，编辑及管理员可以发布评论和点赞。库内管理员管理权限和评论，文档编辑继续共用在线协同草稿与索引。阅读页右上角集中分享、编辑、评论和大纲快捷入口；点赞及评论固定在右下方，文末提供富文本评论和点赞入口，右侧大纲独立滚动并定位当前标题。召回片段位于文档信息区。
- 数据库升级至版本 8。全量 19 项 Python 测试通过（含真实模型），TypeScript、修改范围 Oxlint、workspace 构建通过。独立浏览器与权限账号验证目录操作、正文展示、代码复制、大纲、分享登录回跳、评论点赞和文档管理。
- 截图保存在 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage16-document-workspace/`。

- 导入的 TXT、Markdown、CSV、TSV 和 JSON 支持协同文本编辑，保存保留文件名、原文件类型并重新索引；管理员和编辑可保存，只读权限禁止编辑。新版实际浏览器验证顶部四个入口、右侧常驻大纲、评论加粗持久化、TXT 文件编辑及下载。全部 20 项 Python 测试通过。截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage18-inline-discussion/`。

- 最新品牌方案采用绿色主操作与明暗中性色。知识库内部隐藏工作台图标侧栏，目录顶部 K 入口返回知识库列表；平台级团队切换、在线评测、主题及账号仍从工作台访问。
- 已在浏览器验证绿色编辑按钮、库内左侧目录贴边、返回工作台、团队与在线评测入口和深色主题。截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage19-green-navigation/`。

- 工作台左侧菜单显示知识库和在线评测的名称，底部为团队与个人菜单，主题切换归入个人菜单。库内目录底部去除文档数量栏。

- 最新工作台侧栏使用顶部品牌团队菜单和头像，搜索及新建入口位于导航上方，知识库菜单可展开实际库列表，底部「更多」提供主题、检索模型和服务状态。

- 当前品牌英文名称为 KBase；工作台底部取消更多菜单及主题、模型和服务状态入口，顶部团队与个人菜单继续提供必要操作。

## 多语言工作台

- 工作台右上头像 → 语言，选择简体中文、English、한국어。语言偏好保存于浏览器；登录、目录阅读、编辑、导入、评测及成员管理使用当前语言，真实文档与成员名称仍显示原文。
- 浏览器实测三种语言切换、刷新记忆及各主要界面。截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage23-languages/`。

## 多人协同编辑灰度验证

- 可视化正文显示其他在线编辑者的姓名、颜色光标和文字选区；Markdown 源码及导入文本编辑显示其他编辑者所在行。位置通过共享 CRDT 相对坐标同步，离开编辑时清除。
- 使用 9381 独立测试服务、独立 SQLite 数据目录和两个具备编辑权限的 Chrome 登录会话验证双向选区、不同段落及同一文本位置的并发修改、源码行号、离开清理、重新进入恢复草稿、保存后只读用户获取正式版本。Python 测试 19 项通过、1 项模型专项跳过，TypeScript、Oxlint 和 workspace 构建通过。截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage25-collaboration-canary/`。

## 后端按功能分层与通用召回

后端现位于 `backend/`，前端位于 `web/`。算法链路、模型 Provider 输入输出约定、环境变量与通用 Query 调用方式见 [项目开发文档](../../docs/kbase/README.md)。在线评测与 Query API 共用权限过滤、BM25/向量双路召回、RRF 初排序和模型重排序。

- 22 项 Python 测试（含真实本地模型与独立 Provider 接口）、前端类型检查、workspace 生产构建及浏览器原有 78 篇京东售后文档与 20 条评测记录回看通过。
- 使用通用 Query 对 20 条售后问题重新召回。所有 Top 5 片段、排名、原文及 100 个分数完全一致，Top 1 90%、Top 5 100%。PDF 图片位置及原图读取通过。详见 [召回质量基线](../../docs/kbase/retrieval-regression.md)。

## 知识库独立 Token 与向量化机制验收

- 数据库升级至版本 9，原有文档、向量及记录保留。新增知识库 Token 签发、脱敏列表、有效期和撤销；外部 Query 严格按唯一知识库 Token 授权。在线评测仍按成员权限。
- 23 项 Python 测试通过，包含真实模型、Token 权限、图片授权、忙碌模型持久排队及文档修订自动索引。前端类型检查、Oxlint 和 workspace 构建通过。
- Chrome 灰度服务验证 Token 创建、查询、跨库拒绝和撤销，截图位于 `/Users/nahongze/Documents/code/ragflow-ui-shots/stage29-library-tokens/01-知识库Token管理.png`。20 条京东售后回归的 Top 5 命中及分数完全一致。
- [Token 及外部 API](../../docs/kbase/query-api.md) 与 [向量化排队和更新机制](../../docs/kbase/embedding-jobs.md)。
