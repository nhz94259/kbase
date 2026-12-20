# KBase development instructions

## Product and runtime

- KBase is a multi-team knowledge management and recall product. Its only business application entrypoint is `cmd/kbase_server/main.go`.
- Business modules and retrieval algorithms live in `backend/kbase/`. The shared Go document parsers, knowledge compilation components, agent harness, MCP definitions and source connectors live in `internal/`.
- `web/` is the React + TypeScript + Vite workspace. Read `web/AGENTS.md` before editing frontend files. The workspace route is `/knowledge-workspace`.
- `backend/knowledge_workspace/` contains the standalone Embedding and Rerank model APIs, provider adapters, shared model admission persistence, and the one-shot SQLite-to-PostgreSQL migration tool. All business requests use the Go application.
- `backend/deploy/compose.yaml` deploys the Go application with independently scalable model services, optional OpenAI-compatible Chat, PostgreSQL (workspace schema v12), shared files/images and Nginx. `sdk/python/` remains a client library.
- Current architecture, API contracts and deployment instructions are under `docs/kbase/`. Migration and quality baselines are under `specs/007-go-kbase-migration/` and `specs/008-library-compilation-overview/`.

## Working rules

- Preserve ranked hits, scores, model provider contracts, and team/library authorization. Shared features, source tasks, persisted workflows and external APIs must enforce database-backed team and library permissions.
- Reuse existing implementation paths. Remove obsolete paths and tests of retired surfaces. Keep changes local to the owning module and preserve relevant user edits.
- Go application changes require real Go validation. For model changes, keep the independent HTTP inference contract and test model/provider behavior. Never replace production ranking or permission checks with mock data.
- Consult the relevant Spec Kit artifacts for changes to scope and acceptance criteria. Validate against the fixed retrieval baseline and isolated mixed-load scenarios.
- Keep `//go:build` tags intentional. Integration tests that access real services use `integration`; full pipeline tests use `e2e`; resource-intensive local tests use `manual`. Default unit tests must be independent of external services.
- GORM string IDs must use bound predicates such as `Take(&row, "id = ?", id)`. Use named unique indexes (`uniqueIndex:...`) and check existing index columns before migrations.
- Enterprise extensions use the existing `ee` build constraints and minimal OSS stubs where retained shared dependencies require them.
- Preserve copyright headers and the Apache 2.0 license. Follow `.github/pull_request_template.md` for PRs.

## Build and tests

```bash
bash build.sh --kbase
bash build.sh --test ./backend/kbase/...
bash build.sh --test-integration-go ./backend/kbase/ingestion ./backend/kbase/tests
(cd web && npm run build:workspace && npm run type-check)
```

Use `build.sh` for Go build/test commands so CGO static libraries and analyzer resources are linked correctly. Prepare native dependencies with `uv run tools/scripts/download_dev_deps.py`, and provision runtime assets with `uv run deps/download_deps.py` for image builds. These Python programs are build tooling. Inspect `internal/development.md` for native build troubleshooting. Execute the application binary with `-h` after linking. Use LLD 20 on Linux where the system's older linker produces startup crashes.

For frontend changes use the narrowest useful lint, type-check, tests or workspace build. For the independent model APIs, use `PYTHONPATH=backend` with the backend environment and run `pytest backend/tests`.
