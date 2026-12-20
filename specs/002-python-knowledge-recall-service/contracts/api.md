# Knowledge workspace contracts

Login and health endpoints are public. Account creation requires a team administrator, except for first-account initialization by the local operator. Other product requests authenticate via a Python workspace session. Response uses the standard
`{code,data,message}` envelope. Errors return nonzero code. Product paths are below
`/api/v1/knowledge-workspace`. IDs are server-generated. Document API calls from the workspace
use `X-Knowledge-Workspace-Team` to select a verified member team; API tokens cannot roam.
Team-scoped callers verify resource ownership, and Python authorization rejects reader mutations.

| Method/path | Body / result |
|---|---|
| GET /teams | Team array; id, name, description, role, member_count. |
| POST /teams | name, description → new team. |
| GET /teams/:team_id/members | Member array: id (user ID), name, account, role. |
| POST /teams/:team_id/members | account, role; optional nickname and initial password together → create account and add member. Existing account can be added using account and role; credentials are never modified by this operation. |
| PATCH /teams/:team_id/members/:user_id | role → changed member or acknowledgement. |
| GET /teams/:team_id/libraries | Library array: id, team_id, name, description, effective role, document_count, image_count, updated_at. Only accessible libraries are returned. |
| POST /teams/:team_id/libraries | name, description → created library. |
| GET /teams/:team_id/libraries/:library_id/members | Library administrators list effective members, team_role, library_role, role. |
| POST /teams/:team_id/libraries/:library_id/members | Assign an explicit library role to an existing or newly created account. |
| PATCH /teams/:team_id/libraries/:library_id/members/:user_id | role → update explicit role; null resets team inheritance or revokes independent library membership. |
| GET /teams/:team_id/libraries/:library_id/tokens | Administrators list token metadata and masked hints. |
| POST /teams/:team_id/libraries/:library_id/tokens | name, expires_in_days (30, 90, 365 or null) → newly issued token, visible once. |
| DELETE /teams/:team_id/libraries/:library_id/tokens/:token_id | Revoke that library token. |
| POST /teams/:team_id/query | Library API Token required; exactly one dataset ID, query, top_k (1–50, default 5) → ranked hits without creating an evaluation record. |
| POST /teams/:team_id/evaluations | dataset_ids, query → unsaved server-generated evaluation record. |
| PATCH /teams/:team_id/evaluations/:id | Mark previously generated evaluation saved. |
| GET /teams/:team_id/evaluations | Saved evaluations of caller with currently authorized scope. |

Evaluation record: id, created_at, team_id, team_name, libraries `[{id,name}]`, query,
results `[{id,document_id,document_name,library_id,library_name,snippet,score,page?,image?,image_id?,image_refs?,positions?}]`,
saved. Roles: owner/admin/normal/reader. Owner is shown as administrator. Score is actual cross-encoder relevance; order is preserved. Image data derives from actual returned chunk refs.

Python product document contracts below `/api/v1` (with selected team header):

- POST /datasets/:dataset_id/documents: multipart file and optional parent_path; returned document ID.
- POST /datasets/:dataset_id/documents/parse: document_ids array; check success_count.
- GET /datasets/:dataset_id/documents: paginated documents, optional id filter; ingestion_status,
  progress, progress_msg, name, size, updated_at/update_date, chunk_count, image_count, parent_path, authored, revision and available thumbnail. The response also includes explicit group paths (including empty groups) and directory_paths containing full explicit and imported directory hierarchies, plus directory_order keyed by node ID. The response includes a library-wide summary of total, indexed, active, failed and image counts independent of search filters.
- POST /datasets/:dataset_id/groups: name, parent_path → persistent group path.
- PATCH /datasets/:dataset_id/groups: path, name, parent_path → renamed or moved group path, preserving all descendants.
- PATCH /datasets/:dataset_id/documents/:document_id/location: parent_path → moved document within the library.
- PATCH /datasets/:dataset_id/directory/move: node_id, parent_path, ordered_ids → atomic move and sibling ordering (g: relative group path, d: document ID).
- POST /datasets/:dataset_id/documents/markdown: title, parent_path → newly authored document.
- GET /datasets/:dataset_id/documents/:document_id/markdown: title, content, revision for an authored document or supported imported text. Imported text preserves its file name and source type.
- PUT /datasets/:dataset_id/documents/:document_id/markdown: title, content, expected revision → updated document, queued for indexing when nonempty. Stale revisions return 409. After a collaborative draft is initialized, edits use the authenticated collaboration channel to prevent replacing the shared draft.
- GET /datasets/:dataset_id/documents/:document_id/chunks: paginated authorized content, image references and positions.
- GET /datasets/:dataset_id/documents/:document_id: protected original file download.
- GET /datasets/:dataset_id/documents/:document_id/discussion?page=1: authorized document comments (50 per page), comment_count, like_count and current user's liked state.
- POST /datasets/:dataset_id/documents/:document_id/comments: content (1–2000 characters) → persisted comment ID; editor or administrator.
- DELETE /datasets/:dataset_id/documents/:document_id/comments/:comment_id: delete own comment or administer comments; the comment must belong to the authorized document.
- PUT /datasets/:dataset_id/documents/:document_id/like: liked boolean → idempotent per-user reaction; editor or administrator.

- POST /api/v1/auth/login: account (nonempty text with no email-format requirement), password → user and Authorization header. The email field is also accepted for existing clients.
- POST /api/v1/auth/logout: revoke session.
- GET /api/v1/users/me: current user.
- GET /api/v1/knowledge-workspace/models: configured runtime model names.
- GET /api/v1/knowledge-workspace/images/:id: authenticated image bytes scoped by document; external callers can use the corresponding library API Token.

## Collaborative document editing

`WS /api/v1/knowledge-workspace/teams/:team_id/libraries/:library_id/documents/:document_id/collaboration`
requires the `k-collaboration` subprotocol and `token.<session-token>` authentication. Only effective editors and administrators of an authored document or supported imported text file can connect, update or publish. The server sends an initial `state` containing the base64 CRDT update, state vector, published revision and the current connection `peerId`. Client `update` messages provide an ID and base64 Yjs binary update; acknowledged updates are durable and broadcast to peers. `selection` messages contain a `selection` object with base64 Yjs relative positions `anchor` and `focus`, or `null` to clear it. Positions are ephemeral and scoped to the authorized connection and document. `presence` reports active users and per-connection selections with server-assigned `peerId`, authenticated `userId`, and `name`. Client `publish` requests save the merged draft, and `published` / `saved` report the resulting canonical revision. On reconnect, state-vector reconciliation merges any missing local operations. Readers use the published Markdown endpoint. The single-instance server serializes edits and publishes within each document room.

## General Query API

`POST /api/v1/knowledge-workspace/teams/{team_id}/query` requires a valid library API Token as Bearer authentication. The body is `{"query":"...","dataset_ids":["library-id"],"top_k":5}`. The query must contain 1–500 characters after trimming; the explicit library list must contain exactly the library bound to the Token, within the requested team. The response envelope contains `data.query`, `team_id`, `libraries`, `top_k` and `results`. Each result has `rank` (1-based), `chunk_id`, `document_id`, `document_name`, `library_id`, `library_name`, `snippet`, `score`, and optional `page`, `positions`, `image_refs`, `image_id` and `image`. Score is the configured reranking provider's relevance score. The Token is checked before retrieval and after inference for scope, expiry and revocation; the request does not create an evaluation record.

The independent model provider contracts and HTTP configuration are documented in [模型 Provider 接入](../../../docs/kbase/model-providers.md).
