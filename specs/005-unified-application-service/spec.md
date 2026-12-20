# Feature Specification: KBase unified application service

**Feature**: 005-unified-application-service
**Status**: Implemented and accepted locally
**Input**: Consolidate all business modules into a scalable Python application, with independent embedding and rerank model services. Preserve recall quality.

## User Scenarios & Testing

### US1 — Unified deployment (P1)
As an operator, I can deploy one application service type and scale it to multiple replicas. Each serves the complete existing web, document, permission, collaboration, evaluation and query interfaces and processes ingestion tasks.

**Independent test**: Start two app instances on a shared PostgreSQL and file store. Authenticate on one, upload on the other, retrieve the resulting index from either, and route both HTTP and WebSocket through the same gateway.

1. Given two ready app replicas, when a user uploads a file and queries the library on different replicas, both see the same authorized document and ranking.
2. Given a replica is stopped, when requests reach the surviving replica, existing sessions, uploads and queries still work.
3. Given embedding and reranking services have separate endpoints, when the app scales, both model services stay independently deployable and their global capacity constraints remain effective.

### US2 — Durable asynchronous indexing and collaboration (P1)
As an editor, I can upload and update documents in the replicated application while parsing and embedding run concurrently, with durable queue state and recovery from an abandoned lease. Collaborative editing across replicas synchronizes in real time.

**Independent test**: Use real PostgreSQL, independent worker processes for lease-failure injection, and multiple application replicas; verify publication, revision and permission checks.

1. Given simultaneous replicas, when a document is uploaded, only the current leased revision publishes an index.
2. Given a killed worker, when its lease expires, another worker resumes from the durable queue or checkpoint.
3. Given simultaneous edits on different replicas, when a revision is published, both editors observe it and its new content is indexed.
4. Given a limited model, when background embedding competes with query embeddings, the existing global gate continues to prioritize interactive requests.

### US3 — Recall non-regression (P1)
As a caller, I receive the same ranked hits, source snippets and model scores for the existing representative 20-question JD aftersales evaluation with the same index and model identity.

**Independent test**: Query the 78-document frozen corpus using real model services through alternating app replicas. Compare each ordered hit identifier, snippet, and score against the saved baseline.

### Edge Cases
- Missing database URL or model service credentials must fail application startup.
- Temporary model failures remain retriable, with existing checkpoint and revision semantics.
- The gateway must block internal model endpoints and route HTTP and WebSocket to available app replicas.
- A replica may terminate during an indexing job; durable leases protect published data.

## Requirements

- **FR-001**: Production has a single business deployment type, plus separate embedding and rerank services. Each app replica exposes all existing public API paths.
- **FR-002**: App replicas share PostgreSQL metadata and the same document/image store. Production requires shared durable PostgreSQL.
- **FR-003**: Each replica runs independent configurable parse and embed worker pools in its application process. The existing durable queue, lease ownership, retry policy, parsed artifact and checkpoint mechanisms are reused.
- **FR-004**: Application instances use the existing authenticated remote model contracts and preserve model-wide concurrency and pacing.
- **FR-005**: Ingress serves all user-facing routes via the same replicated service, including WebSocket. Internal inference routes remain private.
- **FR-006**: Existing user sessions, team/library permissions, library tokens, documents, evaluation records and collaborative state remain compatible.
- **FR-007**: Existing parsing, chunking, embedding, retrieval, rank fusion and reranking computations and index format remain unchanged.
- **FR-008**: Provide reproducible deployment instructions, automated integration coverage, replica failover evidence and real-model regression results.

## Success Criteria

- **SC-001**: Two app replica processes and two model service processes operate behind one gateway on the existing database and storage.
- **SC-002**: Full Python test suite passes including real PostgreSQL concurrency, failure recovery, model capacity, access isolation and collaboration.
- **SC-003**: All 20 baseline queries preserve ordered top-five hit IDs and snippets, with absolute score differences <= 1e-5.
- **SC-004**: Stopping one app replica leaves surviving app able to serve public requests and index documents.
- **SC-005**: Compose validates and the application image starts in the unified role.

## Assumptions

The confirmed UI and public interfaces remain in scope unchanged. PostgreSQL and ingress are supporting infrastructure. Production replicas on separate hosts require a shared writable durable file store and network access to PostgreSQL and both model services. Single-host replication is exercised locally using PostgreSQL and the same shared file directory. The established local SQLite mode remains available for development and tests. The benchmark uses the already configured real models and saved index, with no provider or scoring change.
