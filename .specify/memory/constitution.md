<!--
Sync Impact Report
Version change: 2.0.0 → 3.0.0
Modified principles: III. One Real Data Path — Go becomes the single business runtime after verification; independent inference services remain Python or external
Added sections: none
Removed sections: none
Follow-up TODOs: none
-->
# RAGFlow Knowledge Recall Constitution

## Core Principles

### I. Confirmed User Experience

The approved Chinese workspace and its documented interaction flows MUST be preserved.
Changes to workflow or navigation require an explicit product requirement. Functional errors,
empty states, and genuine processing states MUST be visible in the approved interface.

### II. Tenant Isolation and Authorization

Every shared-resource operation MUST identify the authenticated caller and enforce team
membership and the action's role server-side. Resource identifiers and client-provided team IDs
are untrusted. Read, write, document ingestion, and retrieval scope MUST be checked for every
request. Tests MUST cover access from another team and a user with insufficient privileges.

### III. One Real Data Path

Production workflows MUST converge to a Go business application using existing RAGFlow Go modules.
Independent Embedding and Rerank services MUST retain their contracts and model behavior.
The existing Python application and data MUST remain available until all migration acceptance
criteria pass against isolated data, and the production cutover MUST preserve existing data.
All reused capabilities MUST be scoped to the authorized team and knowledge libraries.

### IV. Explainable Retrieval and Quality

Retrieval MUST use the selected authorized document libraries, preserve the returned ranking
and actual scores, and associate every result with the source document and available image
location. Configured vector search and reranking MUST use the existing model and index
mechanisms. Failures and missing models MUST be surfaced to the operator. Quality claims
MUST be supported by reproducible representative queries and evidence.

### V. Safe, Verifiable Evolution

Changes MUST be local to the approved feature, protect existing user files and data, and follow
AGENTS.md and web/AGENTS.md. Persisted schema changes MUST have a versioned upgrade path. Verify the
narrowest relevant tests and the actual user workflow. Clearly report unavailable dependencies,
failed checks, and incomplete requirements.

## Technical Constraints

- KBase uses Go business services, the existing Web workspace and independently deployed inference services.
- The frontend uses React, TypeScript, the existing UI components and semantic theme tokens.
- Business services own team metadata, storage, ingestion, retrieval and evaluation. Model inference remains independently deployable.
- No private credentials, generated binaries, model caches, or uploaded user files may be committed.

## Development Workflow

1. Specify testable behavior and assumptions from confirmed UI and stated goals.
2. Plan with concrete owning code paths, authorization, data ownership and interface contracts.
3. Break work into independently verifiable tasks and track actual completion.
4. Implement and validate Go, independent model services and frontend paths using the feature test commands.
5. Record live verification separately from tests requiring unavailable runtime infrastructure.

## Governance

This constitution guides implementation alongside repository AGENTS.md and the user's
explicit instructions. Amendments require a documented rationale, version update, and
review of affected specifications and plans. Major versions change governing commitments,
minor versions add material guidance, and patch versions clarify existing commitments.
Compliance is checked during plan review, implementation, and validation.

**Version**: 3.0.0 | **Ratified**: 2026-12-18 | **Last Amended**: 2026-12-20
