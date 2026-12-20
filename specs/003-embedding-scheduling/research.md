# Decisions

- SQLite 文档行作为唯一当前任务，BEGIN IMMEDIATE 保证领取原子性；租约 token 及心跳阻止过期 Worker 发布。默认一个 Worker，支持多线程。
- 重试保留向量检查点，重新解析原件以恢复图片引用，按修订、模型、内容哈希匹配。
- 保留已发布 chunks/images，并记录 published_revision、published_name；提交完整新版时原子替换。空正文立即清除。
- Provider 并发优先队列通过 Condition；远程每次 HTTP 请求按配置节流，429/408/5xx/transport 属于暂时性错误；永久错误不重试。配置模型版本可区分同名权重。不同模型索引不混排。
- 现有导入 API 支持明确替换，默认不覆盖；上传即调度。库内统计及重建沿用现有权限。
