<!--
Sync Impact Report
Version change: 1.0.0 → 2.0.0
Modified principles: III. One Real Data Path — Python product service owns the complete workspace workflow; existing RAGFlow Go source and data are preserved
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

Production workflows MUST persist metadata and uploaded contents using the Python product
service. Use real document parsing, vectorization, retrieval and reranking.
The Python product runtime owns the workspace workflow end to end. Prior Go
source and its data are preserved for reference and must not be dependencies of the Python runtime.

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

- The confirmed five-page knowledge-recall product runs on a standalone Python server. Existing RAGFlow Go source is retained outside the product runtime.
- The frontend uses React, TypeScript, the existing UI components and semantic theme tokens.
- The Python product owns its metadata, file storage, ingestion queue, vector index and model lifecycle. Configured external model providers may be used.
- No private credentials, generated binaries, model caches, or uploaded user files may be committed.

## Development Workflow

1. Specify testable behavior and assumptions from confirmed UI and stated goals.
2. Plan with concrete owning code paths, authorization, data ownership and interface contracts.
3. Break work into independently verifiable tasks and track actual completion.
4. Implement and validate Python and frontend paths using the feature test commands.
5. Record live verification separately from tests requiring unavailable runtime infrastructure.

## Governance

This constitution guides implementation alongside repository AGENTS.md and the user's
explicit instructions. Amendments require a documented rationale, version update, and
review of affected specifications and plans. Major versions change governing commitments,
minor versions add material guidance, and patch versions clarify existing commitments.
Compliance is checked during plan review, implementation, and validation.

**Version**: 2.0.0 | **Ratified**: 2026-12-18 | **Last Amended**: 2026-12-18
