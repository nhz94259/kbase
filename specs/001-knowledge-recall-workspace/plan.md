# Implementation Plan: 多团队知识库召回工作台

**Branch**: `main` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

Connect the approved knowledge workspace to the existing RAGFlow Go server. Use real Tenant,
UserTenant, and Knowledgebase ownership, the permission policy, native document upload and
ingestion routes, and dataset search. Add narrowly scoped workspace team administration and
evaluation persistence interfaces. Frontend changes replace mock business data with authenticated
requests and actual processing state, retaining the five confirmed layouts.

## Technical Context

**Language/Version**: Go 1.27.4; React 18 + TypeScript 5.9 + Vite 7.
**Primary Dependencies**: Gin, GORM, RAGFlow dataset/document services, native DeepDoc, configured model factory, search engine, existing shared UI and axios instance.
**Storage**: Existing metadata DB (MySQL/PostgreSQL; SQLite for tests/desktop), existing object storage, configured index and queue. Explicit migrations for new metadata.
**Testing**: Targeted Go unit tests via build.sh, migration/permission/route checks, frontend type check/lint, browser verification against real services where available.
**Target Platform**: Existing RAGFlow server and local browser; shared code maintains desktop buildability.
**Project Type**: Existing integrated Go web service.
**Performance Goals**: Batch data fetches where possible, individual file progress, bounded retrieval candidate window, five displayed results.
**Constraints**: No mock production data or duplicated parsing/indexing; role enforcement at server; no changes to approved main interaction patterns.
**Scale/Scope**: Multiple named teams, members and document libraries, multiple supported formats, real scoped evaluation + saved history.

## Constitution Check

- PASS: Confirmed views are retained, with genuine status and authorization feedback.
- PASS: Team context is explicitly verified against authenticated identity; shared dataset/document permissions enforce read-only restrictions.
- PASS: Native services own document lifecycle and retrieval. New tables/columns use migrations.
- PASS: Real retrieval outputs and model availability are preserved; quality evaluation remains reproducible.
- PASS: Targeted verification, dependency availability and unverified live behavior will be reported.

## Project Structure

### Documentation (this feature)

```text
specs/001-knowledge-recall-workspace/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/api.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
internal/entity/                         # team/evaluation persisted metadata
internal/migration/                      # v000020 and v000021
internal/permission/                     # enforce role checks on shared resources
internal/service/                        # owning tenant/dataset/document service calls
internal/handler/                        # workspace team and evaluation endpoints
internal/router/router.go                # authenticated route registration
web/src/services/knowledge-workspace-*  # typed authenticated client
web/src/pages/knowledge-workspace/       # approved layouts, genuine live state
```

**Structure Decision**: Extend native tenancy and authorization and use scoped calls into dataset,
document and model services. Keep workspace-only evaluation records isolated as an application
resource, without a second document or index implementation.

## Complexity Tracking

No constitution violations. The extra workspace endpoints aggregate data and provide required team
administration/history operations that the existing OSS routes do not supply.
