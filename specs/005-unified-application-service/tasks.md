# Tasks: Unified application service

## Setup
- [x] T001 Review current roles, feature 004 and constitution.
- [x] T002 Establish specification, plan, data model, contracts and acceptance criteria in specs/005-unified-application-service/.

## Foundational / US1
- [x] T003 [US1] Consolidate FastAPI routes and lifespan in backend/knowledge_workspace/app.py.
- [x] T004 [US1] Configure in-process independent stage pools in backend/knowledge_workspace/ingestion/worker.py and retire standalone worker command.
- [x] T005 [US1] Consolidate Docker Compose and gateway in backend/deploy/compose.yaml and backend/deploy/nginx.conf.
- [x] T006 [US1] Exercise complete API, replica availability and role configuration in backend/tests/test_distributed.py.

## US2
- [x] T007 [US2] Verify real PostgreSQL stage handoff, durable lease recovery, cross-replica collaboration, publication, capacity and permissions in backend/tests/test_distributed.py.
- [x] T008 [US2] Run complete Python test suite with real PostgreSQL and cached models.

## US3
- [x] T009 [US3] Compare twenty real-model ranked queries across two app replicas against the existing frozen JD baseline.

## Final acceptance
- [x] T010 Validate Compose, build image and verify application startup.
- [x] T011 Deploy two app replicas behind existing gateway and verify failover and existing data.
- [x] T012 Update docs/kbase/ operational architecture and record acceptance evidence in specs/005-unified-application-service/acceptance.md.

Dependencies: T001–T002 precede application and deployment implementation; T003–T005 precede replica tests, which precede production switch. Automated tests, isolated real-model benchmark and image build can run concurrently after runtime changes. Incremental acceptance begins with unified public interfaces, then indexing/collaboration, and finally strict real-model equivalence.
