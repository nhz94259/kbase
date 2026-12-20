# Data model

| Entity.field | Model and constraint |
|---|---|
| Tenant.ID | Existing unique tenant identifier; generated server-side. |
| Tenant.Name | Nonempty trimmed name, within existing name limit. |
| Tenant.Description | Optional user-provided description, persisted and displayed. |
| UserTenant.TenantID / UserTenant.UserID | Existing unique membership relationship; both referenced entities must exist. |
| UserTenant.Role | owner, admin, normal (editor), or reader; owner cannot be demoted. |
| UserTenant.Status | Joined active membership required for resource access. |
| Knowledgebase.TenantID | Exactly the authorized selected team. |
| Knowledgebase.Permission | Workspace-created library uses team visibility. |
| Knowledgebase.Name / Knowledgebase.Description | Existing dataset name limit and optional description. |
| Knowledgebase.EmbdID / Knowledgebase.TenantEmbdID | Native model configuration references in owning team. |
| Document.KbID | Existing dataset association, verified for progress/list and write. |
| Document.IngestionStatus / Document.Progress | Native task state and fraction progress; only completed indexing is success. |
| WorkspaceEvaluation.ID | Server-generated unique run ID. |
| WorkspaceEvaluation.UserID / WorkspaceEvaluation.TeamID | Authenticated creator and verified tenant. |
| WorkspaceEvaluation.DatasetIDs | Nonempty unique selected dataset IDs belonging to team. |
| WorkspaceEvaluation.Query | Trimmed nonempty question of at most 500 characters. |
| WorkspaceEvaluation.Results | Server-derived ordered snapshot of up to five chunks including source, score and actual image references when present. |
| WorkspaceEvaluation.Saved | Initially false, true on explicit save. Only saved history is listed. |

States: uploaded document → scheduled/running → completed or failed/stopped. Upload errors leave
the other items unaffected. Evaluations are server-generated and only readable by their creator
while scope remains authorized. Team membership checks happen before resource access.
