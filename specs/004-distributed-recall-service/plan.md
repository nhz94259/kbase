# Implementation Plan

## Summary
PostgreSQL 共享元数据及持久任务队列；原件/图片共享 RWX 卷。API、Search、Collaboration、Parser Worker、Embedding Worker、Embedding model、Rerank model 各自独立进程。反向代理保持用户 URL。原有算法与模型调用数学运算不变。

## Technical Context
Python/FastAPI, PostgreSQL 16/psycopg, shared filesystem, Nginx ingress, Docker Compose. 共享数据库事务保障业务检查与写入；任务采用租约和独立阶段，模型容量通过共享租约和有序等待协调。协同 CRDT 存储仍由数据库持久化，跨实例消息和在线状态共享。

## Constitution Check
PASS — 独立服务保留产品 Python 模块、真实数据、权限及原算法。迁移复制现有元数据和向量字节，验证一致性。

## Project Structure
- backend/knowledge_workspace/core/{database,postgres,migrate}.py
- backend/knowledge_workspace/ingestion/{queue,worker}.py
- backend/knowledge_workspace/app.py and services/{worker,model_api,model_client,model_capacity}.py
- backend/knowledge_workspace/collaboration/{router,drafts,bus}.py
- backend/deploy/{Dockerfile,compose.yaml,nginx.conf}
- backend/tests/test_distributed.py
