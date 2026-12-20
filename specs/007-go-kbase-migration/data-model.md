# Data Model

既有 v12 schema 为迁移验收的数据合同。保留 users、sessions、teams、members、libraries、library_members、library_tokens、documents、document_groups、directory_order、chunks、images、evaluations、collaboration、embedding_checkpoints、parsed_documents、model_permits 与 model_waiters 的字段、约束、关联关系。
- Library.team_id 为所属团队，Editor 等有效权限由团队 owner/admin 和库级成员规则决定。
- Chunk.embedding 为 little-endian float32 数组，embedding_dim 与模型身份必须匹配。
- Token.token_hash 为 SHA256，Token.library_id 固定，过期与撤销检查在推理前后执行。
- Evaluation.user_id 和 team_id 为私有评测记录范围，库和文档授权需重新检查。
- Feature resource.team_id 为服务器验证的团队归属，模型凭据和后台任务不得越权。
