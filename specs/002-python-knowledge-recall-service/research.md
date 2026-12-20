# Research decisions

- Existing five-page workspace already has typed API services and native React components.
  Keep the request shapes and preserve navigation; use a product entry route and real Python login.
- FastAPI with SQLite and immutable local file storage gives an independently runnable Python
  product with transactions, foreign keys, restart recovery and a clear deployment boundary.
  A thin proxy to the old Go APIs cannot satisfy the confirmed replacement.
- Native Python parsers cover common modern office and PDF formats; PDF page/image references
  and office embedded images can be extracted directly. OCR provides searchable text for scanned
  pages and images when available. Unsupported or damaged inputs fail explicitly.
- The prior validation cache already contains BAAI/bge-small-zh-v1.5 and bge-reranker-base.
  Real model inference can run inside the Python backend; optional model-service configuration is
  possible. Persist normalized vectors; combine lexical and dense candidates before reranking,
  preserving actual scores and image references.
- Existing prior Go database, uploads and screenshots remain intact. Only test fixtures and known
  local demonstration accounts may be recreated using the Python API. Do not automatically move
  arbitrary data or credentials between systems.

## 文档管理产品调研及开源代码复用

| 产品 / 项目 | 借鉴的能力 | K 当前处理 |
| --- | --- | --- |
| [BookStack](https://www.bookstackapp.com/) / [角色与权限](https://www.bookstackapp.com/docs/user/roles-and-permissions/) | 书籍、章节、页面层次、内容级权限、文档修订 | 知识库与分组目录作为组织层次，团队角色及知识库独立成员角色已经落实。 |
| [Docmost](https://docmost.com/docs/) | 空间、实时协同编辑、页面历史、搜索、附件 | 借鉴协作写作与空间组织；协同通过 Yjs/pycrdt 接入现有 Python 服务。 |
| [Yjs](https://github.com/yjs/yjs) / [pycrdt](https://github.com/y-crdt/pycrdt) | 实时 CRDT 合并和跨语言状态同步 | 浏览器使用 Yjs，Python 使用兼容的 pycrdt，现有 Lexical 编辑器转换共享 Markdown 的文本变化。 |
| [Paperless-ngx](https://github.com/paperless-ngx/paperless-ngx/blob/dev/docs/usage.md) | 文档标签、类型、归档和权限、批量文件管理 | 本地文件导入与索引已实现，元数据和归档工作流待完善。 |
| [Confluence](https://support.atlassian.com/confluence-cloud/docs/move-copy-and-hide-pages/) | 目录跨层级移动和拖拽排序、权限控制 | 目录移动和排序通过 Python 服务持久化。 |
| [React Arborist](https://github.com/jameskerr/react-arborist) | MIT 许可的 React 虚拟化树、键盘导航、拖拽排序和跨组移动 | 已以 npm 依赖接入库内目录，配合 @dnd-kit/core；沿用 K 的中文菜单和样式，真实路径及排序数据由 Python 管理。许可证保留于 web/public/licenses。 |

通过用户提供的语雀知识库，在已登录的 Chrome 中查看了实际知识库目录、阅读页及在线编辑页。K 沿用空间内目录及正文切换，在线协作增加共享草稿、在线成员、远程光标及选区、保存发布。后续继续完善导入文档重命名、文档复制、软删除和回收站；历史版本及恢复；标签、类型、全文查找及批量管理；细粒度文档权限及行内评论。已实现的向量索引、召回和评测继续使用统一 Python 数据与授权。
