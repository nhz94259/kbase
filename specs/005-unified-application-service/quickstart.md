# Quickstart

From repository root, build the workspace frontend with `cd web && npm run build:workspace`. Configure POSTGRES_PASSWORD and WORKSPACE_INTERNAL_TOKEN securely. Use `docker compose -f backend/deploy/compose.yaml up -d --build --scale app=2`. Embedding and rerank services can be scaled independently. Open http://127.0.0.1:9380/knowledge-workspace.

Set WORKSPACE_TEST_DATABASE_URL to a PostgreSQL instance permitted to create isolated test databases. Run `cd backend && WORKSPACE_RUN_MODEL_TESTS=1 .venv/bin/python -m pytest -q` with the existing configured model cache. Evaluate the 20 frozen JD queries against the same corpus and model identities across the two application replicas. Stop one replica and verify the remaining one serves authorized requests and drains queued documents.
