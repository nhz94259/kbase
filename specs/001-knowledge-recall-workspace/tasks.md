---
description: "Implementation tasks for the RAGFlow knowledge recall workspace"
---

# Tasks: 多团队知识库召回工作台

**Input**: Design documents from `specs/001-knowledge-recall-workspace/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [API contracts](contracts/api.md).

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup (Shared Infrastructure)

- [X] T001 Verify Go version, native dependency preparation, Docker/runtime status and existing ignore files in `go.mod`, `build.sh`, `.gitignore`, `.dockerignore`, `web/.gitignore`; document unavailable infrastructure in `quickstart.md`.
- [X] T002 Verify approved UI routes, authentication mechanism and service entry points in `web/src/pages/knowledge-workspace/`, `internal/router/router.go` and `internal/handler/auth.go`.

## Phase 2: Foundational (Blocking Prerequisites)

- [X] T003 Define authoritative team context, endpoint contract and client type boundary using `contracts/api.md` and `web/src/interfaces/database/knowledge-workspace.ts`; reuse existing authenticated routes and response conventions.
- [X] T004 Verify migration numbering and permission/service integration points in `internal/migration/`, `internal/permission/` and `internal/service/dataset/`.

## Phase 3: User Story 1 — Real teams, roles and libraries (P1)

**Goal**: Real persistence and enforceable team isolation.

**Independent Test**: Create team and libraries, add registered accounts with roles, reload, attempt unauthorized operations.

- [X] T005 [P] [US1] Add named team description migration and persisted team metadata in `internal/entity/tenant.go` and `internal/migration/v000020_knowledge_workspace_team.go`, respecting `data-model.md` fields Tenant.ID, Tenant.Name, Tenant.Description.
- [X] T006 [P] [US1] Enforce active membership and reader/editor/admin/owner role checks in `internal/permission/`, `internal/service/dataset/crud.go`; respect `data-model.md` UserTenant.TenantID, UserTenant.UserID, UserTenant.Role, UserTenant.Status, Knowledgebase.TenantID, Knowledgebase.Permission.
- [X] T007 [US1] Implement team list/create, member list/add/update, scoped workspace library list/create and team-context helper in `internal/handler/knowledge_workspace.go`; honor `data-model.md` Tenant.ID, Tenant.Name, Tenant.Description, UserTenant.Role, UserTenant.Status, Knowledgebase.TenantID, Knowledgebase.Permission, Knowledgebase.Name, Knowledgebase.Description, Knowledgebase.EmbdID, Knowledgebase.TenantEmbdID; delegate native dataset creation.
- [X] T008 [US1] Register workspace routes and validated native team-selection middleware in `internal/router/router.go`; enable the team owner to configure team models through existing model settings.
- [X] T009 [P] [US1] Replace mock team/library/member store, bootstrap and role-controlled actions using `web/src/services/knowledge-workspace-service.ts`, `web/src/pages/knowledge-workspace/model.ts`, `index.tsx`, `members.tsx` and scoped model settings in `web/src/utils/next-request.ts`.
- [X] T010 [US1] Verify team and role security with targeted Go tests in `internal/permission/` and `internal/handler/`, including cross-team access and reader write denial.

## Phase 4: User Story 2 — Real local batch ingestion (P1)

**Goal**: Genuine upload, native parsing and vectorization status.

**Independent Test**: Import real supported files plus unsupported file; verify status and persistent documents.

- [X] T011 [P] [US2] Connect selected file bytes and relative folder paths to native upload/parse/list APIs using `web/src/services/knowledge-workspace-document-service.ts` and `web/src/pages/knowledge-workspace/imports.tsx`; respect `data-model.md` Document.KbID, Document.IngestionStatus, Document.Progress.
- [X] T012 [P] [US2] Render real document list, counts, details and ingestion states in `web/src/pages/knowledge-workspace/documents.tsx`, integrating with shared types; enforce viewer role and native scope.
- [X] T013 [US2] Check actual ingestion path, error semantics and partial batch success using `specs/001-knowledge-recall-workspace/quickstart.md` and targeted frontend validation.

## Phase 5: User Story 3 — Real online evaluation and history (P1)

**Goal**: Server-generated ranked retrieval and persisted records.

**Independent Test**: Query selected libraries with indexed representative documents, save and reopen, verify scope isolation.

- [X] T014 [P] [US3] Define server evaluation entity and migration in `internal/entity/workspace_evaluation.go`, `internal/migration/v000021_knowledge_workspace_evaluation.go`; respect `data-model.md` WorkspaceEvaluation.ID, WorkspaceEvaluation.UserID, WorkspaceEvaluation.TeamID, WorkspaceEvaluation.DatasetIDs, WorkspaceEvaluation.Query, WorkspaceEvaluation.Results, WorkspaceEvaluation.Saved.
- [X] T015 [US3] Implement authenticated scoped query/persistence/history using real dataset search and rerank configuration in `internal/service/workspaceevaluation/service.go`, `internal/handler/workspace_evaluation.go` and `internal/router/knowledge_workspace_evaluation.go`; validate all selected datasets and document access as specified in `data-model.md`.
- [X] T016 [P] [US3] Connect confirmed online evaluation view in `web/src/pages/knowledge-workspace/evaluation.tsx` and `web/src/services/knowledge-workspace-evaluation-service.ts`, preserving selection, ranked results, score, real source/image metadata and saved records.
- [X] T017 [US3] Verify query and history authorization and accurate result response via targeted tests and representative validation in `internal/service/workspaceevaluation/` and `quickstart.md`.

## Final Phase: Polish & Cross-Cutting Concerns

- [X] T018 Validate targeted Go packages, server build/help when dependencies permit, and frontend type check/lint/format via `build.sh` and `web/package.json`.
- [X] T019 Validate all five UI flows against real backend when available; preserve stage-one screenshots and capture stage-two evidence under `/Users/nahongze/Documents/code/ragflow-ui-shots/`; record environment limitations in `quickstart.md`.

## Dependencies & Execution Order

Setup T001–T002 precedes shared contract T003–T004. Team data and permission implementation
(T005–T008) is prerequisite for live team-scoped document and evaluation flows. Client work
T009, T011–T012 and T016 can be developed independently against the agreed contract. Evaluation
metadata T014 can be developed separately from team UI; T015 depends on team context and T014.
Validate each story and final integration after the required implementations are available.

## Parallel execution examples

- US1: permission policy checks and description migration use separate files.
- US2: document service and queue implementation can be developed alongside team UI against the contract.
- US3: evaluation persistence and frontend interaction use separate interface and application files.

## Implementation Strategy

Deliver real teams and isolation first; extend with actual native ingestion; then run real scoped
retrieval and save history. Integrate without changing approved page navigation. Mark a task
completed only after its relevant implementation/check is verified. Record real runtime blockers
without marking unverified end-to-end checks completed.
