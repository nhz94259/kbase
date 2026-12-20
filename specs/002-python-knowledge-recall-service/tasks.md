---
description: "Python knowledge recall product implementation"
---

# Tasks: K 知识平台

## Phase 1: Setup

- [x] T001 Inspect approved UI, existing contracts, Python dependencies, and previous runtime.
- [x] T002 Create independent product package in `backend/pyproject.toml`.

## Phase 2: Foundational

- [x] T003 Add SQLite schema, transaction helpers and common response contract in `backend/knowledge_workspace/core/database.py` and `core/common.py` according to data-model.md.
- [x] T004 Wire FastAPI application lifecycle, exception responses, startup and health in `backend/knowledge_workspace/app.py`.

## Phase 3: User Story 1 — Teams, libraries, membership

- [x] T005 [P] [US1] Implement administrator-created member accounts, login, sessions and authorization in `backend/knowledge_workspace/access/` for User, Session, Team, Member and Library constraints in data-model.md.
- [x] T006 [US1] Implement team, member and library endpoints, role boundaries and app-level authentication; test real access in `backend/tests/`.
- [x] T007 [P] [US1] Wire product entry, login, logout, and existing five screens in `web/src/routes.workspace.tsx` and `web/src/pages/knowledge-workspace/`, preserving approved interactions.

## Phase 4: User Story 2 — Ingestion

- [x] T008 [P] [US2] Implement actual uploads, parsers and image extraction in `backend/knowledge_workspace/ingestion/` and `documents/`, respecting Document, Image and Chunk data-model fields.
- [x] T009 [US2] Persist durable worker queue, progress, failures, index vectors and document/image reads scoped to membership in `backend/knowledge_workspace/documents/` and `ingestion/`.
- [x] T010 [US2] Validate multi-file, directory selection, supported format parsing and failure handling through existing product UI.

## Phase 5: User Story 3 — Retrieval and evaluation

- [x] T011 [P] [US3] Implement real normalized embedding and rerank inference in `backend/knowledge_workspace/algorithms/`; persist model identity per Chunk from data-model.md.
- [x] T012 [US3] Implement actual lexical/vector candidate selection, ranking, source/image projection and evaluation history in `backend/knowledge_workspace/search/`, `algorithms/` and `evaluation/`; enforce all Evaluation and Chunk scope fields.
- [x] T013 [US3] Run targeted authorization, history and actual semantic model tests in `backend/tests/`.

## Final Phase

- [x] T014 Run independent Python API and frontend development servers, stopping the prior Go verification runtime only after the Python product is ready.
- [x] T015 Verify five-screen browser flows, cross-account isolation and representative real queries, capture Python-stage screenshots, and record results in `quickstart.md`.

Foundational tasks precede runtime integration. US1, ingestion parsers, and model inference can
be authored in separate files in parallel against the agreed schema; integrated user tests require
all related endpoints. No previous Go source or user data is deleted.

- [x] T016 Replace public account registration with administrator-managed member account creation and local initial-account bootstrap.
- [x] T017 Apply K 知识平台 branding to the workspace, login, browser title and favicon.
- [x] T018 Persist collaborative Markdown CRDT drafts in SQLite and authorize WebSocket editing, presence and publication in the Python service.
- [x] T019 Connect the existing visual editor and Markdown source to Yjs collaborative drafts, with synchronization feedback and reconnect reconciliation.
- [x] T020 Validate independent concurrent browser sessions, draft recovery, publishing, indexing and reader authorization.
- [x] T021 Implement directory-first library home, navigation controls, reading outline and collapsible/copyable code blocks, retaining document management and collaboration entry points.
- [x] T022 Implement authorized sharing links with login return, persistent document comments and reactions, and reader/editor/admin permission checks.
- [x] T023 Validate the redesigned document experience in Chrome and record screenshots and API tests.
- [x] T024 Implement remote carets, selections and source line indicators for the shared draft, and verify them with independent editor accounts in Chrome.

- [x] T025 Organize the Python product under `backend/` by feature and group workspace React modules under `web/`, preserving storage and UI routes.
- [x] T026 Extract independent embedding and reranking provider contracts, hybrid retrieval, rank fusion and reranking modules, and expose an authorized generic Query API shared with online evaluation.

- [x] T027 Implement per-library API Token creation, list, expiration, revocation, and strict external Query/image authorization; add a management dialog and API usage instructions.
- [x] T028 Inspect and verify existing durable ingestion queue, automatic document revision indexing and busy-worker waiting; document remaining production scheduling work.
