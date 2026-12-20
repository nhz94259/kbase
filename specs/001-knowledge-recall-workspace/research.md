# Research decisions

## Tenancy and permissions

**Decision**: Use Tenant, UserTenant and Knowledgebase directly. Named teams have active owner
membership, a root folder, and team-visible libraries. Store team description and distinguish
team ownership without creating shadow libraries. Roles are owner/admin/normal/reader. The
permission policy enforces reader restrictions on native shared dataset/document access, including
when using native routes directly. API sessions select the explicit team only after a membership
check; tenant-scoped API tokens cannot switch teams.

**Rationale**: OSS login does not switch active tenant, tenant creation and direct role administration
are not available through current team invitation routes, and the existing dataset create service
checks tenant context. Community permissions require extension for a distinct reader role.

**Alternatives**: A sidecar membership database would bypass existing authorization and indexing
scope. Copying credentials between tenants is avoided. Reuse existing provider/model configuration
with explicit validated workspace team scope to let each team owner configure its models independently.

## Document ingestion

**Decision**: POST a file at a time through the existing multipart dataset document API, including
the folder-relative parent path; submit the returned document ID for native ingestion and poll
its real ingestion status and progress. Store the actual document, then surface separate parse
failures. A failed item must not undo unrelated successful uploads.

**Rationale**: Existing DocumentHandler and DocumentService already own object storage, document
metadata, parser dispatch, queue scheduling, chunking and model embedding. The document list
exposes status, progress, error and metadata. Folder paths use existing sanitization rules.

**Alternatives**: A workspace-specific file parser or second queue would diverge from the owning
workflow. Client-only progress cannot establish index completion.

## Retrieval and history

**Decision**: Use DatasetService.SearchDatasets with checked scope, hybrid/vector retrieval and
configured reranker (when present). Five final results, a wider candidate window, real similarity,
source and available image refs; preserve actual rank. Store a server-generated run snapshot
then mark it saved on explicit save. List saved records of the authenticated creator with
current scope checks.

**Rationale**: This service verifies all dataset permissions, model compatibility, document visibility,
and returns chunk-level image/position data. Persisted snapshots permit reproducible review without
trusting client-submitted result content.

**Alternatives**: Keyword-only browser scoring, synthetic image positions or independent vector
index cannot produce reliable live results.

## Runtime and validation

**Decision**: Use the version from go.mod, the official Go toolchain and existing native dependency
downloader, then build.sh. The current host initially has no running RAGFlow backend, model
configuration or indexing services. Verify independent Go tests, frontend checks, and actual live
workflows when infrastructure is available. Do not claim retrieval accuracy without evidence.
