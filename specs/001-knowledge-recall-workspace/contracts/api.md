# Knowledge workspace contracts

All requests authenticate via existing RAGFlow session. Response uses the standard
`{code,data,message}` envelope. Errors return nonzero code. Workspace paths are below
`/api/v1/knowledge-workspace`. IDs are server-generated. Raw native API calls from the workspace
use `X-Knowledge-Workspace-Team` to select a verified member team; API tokens cannot roam.
Model configuration uses the same header with team owner permission. Team-scoped callers verify resource
ownership, and native permissions reject reader mutations.

| Method/path | Body / result |
|---|---|
| GET /teams | Team array; id, name, description, role, member_count. |
| POST /teams | name, description → new team. |
| GET /teams/:team_id/members | Member array: id (user ID), name, email, role. |
| POST /teams/:team_id/members | email, role → added member. |
| PATCH /teams/:team_id/members/:user_id | role → changed member or acknowledgement. |
| GET /teams/:team_id/libraries | Library array: id, team_id, name, description, document_count, updated_at. |
| POST /teams/:team_id/libraries | name, description → native created library. |
| POST /teams/:team_id/evaluations | dataset_ids, query → unsaved server-generated evaluation record. |
| PATCH /teams/:team_id/evaluations/:id | Mark previously generated evaluation saved. |
| GET /teams/:team_id/evaluations | Saved evaluations of caller with currently authorized scope. |

Evaluation record: id, created_at, team_id, team_name, libraries `[{id,name}]`, query,
results `[{id,document_id,document_name,library_id,library_name,snippet,score,page?,image?,image_id?,positions?}]`,
saved. Roles: owner/admin/normal/reader. Owner is shown as administrator. Score is actual retrieval
similarity; order is preserved. Image data derives from actual returned chunk refs.

Existing native contracts below `/api/v1` (with selected team header):

- POST /datasets/:dataset_id/documents: multipart file and optional parent_path; returned document ID.
- POST /datasets/:dataset_id/documents/parse: document_ids array; check success_count.
- GET /datasets/:dataset_id/documents: paginated documents, optional id filter; native ingestion_status,
  progress, progress_msg, name, size, updated_at/update_date, chunk_count and available thumbnail.
- Existing provider/model/default endpoints needed for configured vector and rerank models, under
  validated workspace team context with owner authorization.
