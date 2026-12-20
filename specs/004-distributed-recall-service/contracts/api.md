# Contracts
- 现有 /api/v1 业务及 Query、在线评测、协同 WebSocket 路径保持不变，统一入口按路径转发。
- 内部模型接口 /internal/v1/info, /internal/v1/embed, /internal/v1/embed-query, /internal/v1/rerank 使用独立 Bearer 服务令牌；返回模型身份、实际 float32 向量或分数，暂时异常 503。
- Worker 执行阶段通过命令角色 parse/embed 独立启动。
- 数据迁移命令接受 SQLite 源、PostgreSQL 目标及共享文件目录，目标必须为空。
