# API and deployment contracts

Existing public HTTP and WebSocket contracts from features 002–004 are unchanged. Each app replica serves all endpoints and the web bundle. GET /health returns role app. POST query accepts the existing scoped library token and returns ordered ranked hits and scores. Internal embedding and rerank RPC endpoints continue to require the model-service token; ingress rejects /internal/. Existing SQLite local mode remains for development and tests.

Production: WORKSPACE_SERVICE_ROLE=app, WORKSPACE_DATABASE_URL, WORKSPACE_EMBEDDING_SERVICE_URL, WORKSPACE_RERANK_SERVICE_URL, WORKSPACE_INTERNAL_TOKEN and shared WORKSPACE_DATA_DIR. WORKSPACE_PARSE_WORKERS and WORKSPACE_EMBED_WORKERS default to one per replica (WORKSPACE_INDEX_WORKERS fallback). Each model service retains its existing WORKSPACE_MODEL_ROLE.
