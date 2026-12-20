package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	permissionresponse "ragflow/internal/permission/response"
	"ragflow/internal/service"

	"github.com/gin-gonic/gin"
)

const workspaceTeamHeader = "X-Knowledge-Workspace-Team"

func respondWorkspaceError(c *gin.Context, err error) {
	var coded *common.CodedError
	switch {
	case errors.As(err, &coded):
		common.RespondError(c, coded.Code, coded.Error())
	case permissionresponse.IsPermissionError(err):
		respondPermissionError(c, err, false)
	default:
		common.Error("Knowledge workspace operation failed", err)
		common.RespondError(c, common.CodeServerError, "Knowledge workspace operation failed")
	}
}

func workspaceSelectTeam(c *gin.Context, teamID string, requirement permission.TenantRequirement) (context.Context, bool) {
	ctx := c.Request.Context()
	teamID = strings.TrimSpace(teamID)
	if teamID == "" {
		common.RespondError(c, common.CodeArgumentError, "A team is required")
		return ctx, false
	}
	// OSS session tokens identify the user, not an owning tenant. Explicit
	// workspace selection is available only after membership validation.
	if c.GetBool("auth_via_api_token") || c.GetBool("auth_via_beta_token") {
		if permission.TenantIDFromContext(ctx) != teamID {
			respondPermissionError(c, permission.ErrPermissionDenied, false)
			return ctx, false
		}
	}
	if err := permission.NewDatabaseChecker(dao.DB).CheckTenant(ctx, teamID, requirement); err != nil {
		respondPermissionError(c, err, false)
		return ctx, false
	}
	if _, err := dao.NewTenantDAO().GetByID(ctx, dao.DB, teamID); err != nil {
		if dao.IsNotFoundErr(err) {
			respondPermissionError(c, permission.ErrPermissionDenied, false)
		} else {
			respondWorkspaceError(c, err)
		}
		return ctx, false
	}
	ctx = permission.WithIdentity(ctx, permission.UserIDFromContext(ctx), teamID)
	c.Set("tenant_id", teamID)
	c.Request = c.Request.WithContext(ctx)
	return ctx, true
}

// WorkspaceTeamContext authorizes a workspace path's team and sets the
// verified tenant context consumed by existing dataset/model services.
func WorkspaceTeamContext(c *gin.Context, requirement permission.TenantRequirement) (context.Context, bool) {
	if c.GetBool("auth_via_api_token") || c.GetBool("auth_via_beta_token") {
		respondPermissionError(c, permission.ErrPermissionDenied, false)
		return c.Request.Context(), false
	}
	teamID := strings.TrimSpace(c.Param("team_id"))
	if header := strings.TrimSpace(c.GetHeader(workspaceTeamHeader)); header != "" && header != teamID {
		respondPermissionError(c, permission.ErrPermissionDenied, false)
		return c.Request.Context(), false
	}
	return workspaceSelectTeam(c, teamID, requirement)
}

// WorkspaceTeamMiddleware accepts an explicit, membership-checked team on
// native dataset and document endpoints. Model configuration remains restricted
// to the team owner because model providers are owner-scoped. Resource
// permission checks still apply in services.
func WorkspaceTeamMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		teamID := strings.TrimSpace(c.GetHeader(workspaceTeamHeader))
		if teamID == "" {
			c.Next()
			return
		}
		path := c.FullPath()
		requirement := permission.TenantMember
		switch {
		case strings.HasPrefix(path, "/api/v1/providers"),
			strings.HasPrefix(path, "/api/v1/models"),
			path == "/api/v1/users/me/models":
			requirement = permission.TenantOwner
		case strings.HasPrefix(path, "/api/v1/datasets/:dataset_id"):
			if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead && !strings.HasSuffix(path, "/search") {
				requirement = permission.TenantEditor
			}
		case strings.HasPrefix(path, "/api/v1/knowledge-workspace/teams/:team_id"):
			// The path-scoped handlers enforce their own action requirements.
		default:
			common.RespondError(c, common.CodeArgumentError, "This endpoint does not accept a workspace team selector")
			c.Abort()
			return
		}
		ctx, ok := workspaceSelectTeam(c, teamID, requirement)
		if !ok {
			c.Abort()
			return
		}
		if datasetID := c.Param("dataset_id"); datasetID != "" {
			var count int64
			err := dao.DB.WithContext(ctx).Model(&entity.Knowledgebase{}).
				Where("id = ? AND tenant_id = ? AND status = ?", datasetID, teamID, string(entity.StatusValid)).
				Count(&count).Error
			if err != nil {
				respondWorkspaceError(c, err)
				c.Abort()
				return
			}
			if count != 1 {
				respondPermissionError(c, permission.ErrPermissionDenied, false)
				c.Abort()
				return
			}
		}
		c.Next()
	}
}

type workspaceNamedRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type workspaceMemberRequest struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

func (h *TenantHandler) WorkspaceListTeams(c *gin.Context) {
	if c.GetBool("auth_via_api_token") || c.GetBool("auth_via_beta_token") {
		respondPermissionError(c, permission.ErrPermissionDenied, false)
		return
	}
	teams, err := h.tenantService.ListWorkspaceTeams(c.Request.Context())
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, teams, "success")
}

func (h *TenantHandler) WorkspaceCreateTeam(c *gin.Context) {
	if c.GetBool("auth_via_api_token") || c.GetBool("auth_via_beta_token") {
		respondPermissionError(c, permission.ErrPermissionDenied, false)
		return
	}
	var req workspaceNamedRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.RespondError(c, common.CodeArgumentError, "Invalid team request")
		return
	}
	team, err := h.tenantService.CreateWorkspaceTeam(c.Request.Context(), req.Name, req.Description)
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, team, "success")
}

func (h *TenantHandler) WorkspaceListMembers(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantMember)
	if !ok {
		return
	}
	members, err := h.tenantService.ListWorkspaceMembers(ctx, permission.TenantIDFromContext(ctx))
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, members, "success")
}

func (h *TenantHandler) WorkspaceAddMember(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantAdmin)
	if !ok {
		return
	}
	var req workspaceMemberRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.RespondError(c, common.CodeArgumentError, "Invalid membership request")
		return
	}
	member, err := h.tenantService.AddWorkspaceMember(ctx, permission.TenantIDFromContext(ctx), req.Email, req.Role)
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, member, "success")
}

func (h *TenantHandler) WorkspaceUpdateMemberRole(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantAdmin)
	if !ok {
		return
	}
	var req workspaceMemberRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.RespondError(c, common.CodeArgumentError, "Invalid membership role request")
		return
	}
	if err := h.tenantService.UpdateWorkspaceMemberRole(ctx, permission.TenantIDFromContext(ctx), c.Param("user_id"), req.Role); err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, nil, "success")
}

type workspaceLibrary struct {
	ID            string `json:"id"`
	TeamID        string `json:"team_id"`
	Name          string `json:"name"`
	Description   string `json:"description"`
	DocumentCount int64  `json:"document_count"`
	UpdatedAt     string `json:"updated_at"`
}

func workspaceLibraryFromKB(kb *entity.Knowledgebase) workspaceLibrary {
	library := workspaceLibrary{ID: kb.ID, TeamID: kb.TenantID, Name: kb.Name, DocumentCount: kb.DocNum}
	if kb.Description != nil {
		library.Description = *kb.Description
	}
	if kb.UpdateDate != nil {
		library.UpdatedAt = kb.UpdateDate.Format("2006-01-02 15:04")
	}
	return library
}

func (h *TenantHandler) WorkspaceListLibraries(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantMember)
	if !ok {
		return
	}
	scope, err := permission.NewDatabaseChecker(dao.DB).QueryScope(ctx, permission.ScopeQuery{
		Kind: permission.ResourceKindDataset, Operation: permission.OperationRead,
	})
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	var kbs []*entity.Knowledgebase
	query := scope.Apply(dao.DB.WithContext(ctx).Model(&entity.Knowledgebase{}))
	if err := query.Where("knowledgebase.tenant_id = ?", permission.TenantIDFromContext(ctx)).
		Order("knowledgebase.update_time DESC, knowledgebase.id").Find(&kbs).Error; err != nil {
		respondWorkspaceError(c, err)
		return
	}
	libraries := make([]workspaceLibrary, 0, len(kbs))
	for _, kb := range kbs {
		libraries = append(libraries, workspaceLibraryFromKB(kb))
	}
	common.RespondSuccess(c, libraries, "success")
}

func (h *TenantHandler) WorkspaceCreateLibrary(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantEditor)
	if !ok {
		return
	}
	var req workspaceNamedRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.RespondError(c, common.CodeArgumentError, "Invalid library request")
		return
	}
	description := strings.TrimSpace(req.Description)
	visibility, language, parserID := string(entity.TenantPermissionTeam), "Chinese", "naive"
	builtin := 1
	// Existing default model settings are per-member. The team's owner sets
	// shared model configuration, so newly created libraries use that same
	// embedding reference even when another editor adds a library.
	owner, err := dao.NewUserTenantDAO().GetOwnerByTenantID(ctx, dao.DB, permission.TenantIDFromContext(ctx))
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	createReq := &service.CreateDatasetRequest{
		Name: strings.TrimSpace(req.Name), Description: &description, Permission: &visibility,
		Language: &language, ParserID: &parserID, ParseType: &builtin, ParserConfig: map[string]interface{}{},
	}
	if strings.TrimSpace(owner.EmbdID) != "" {
		createReq.EmbeddingModel = &owner.EmbdID
	}
	result, code, err := h.datasetService.CreateDataset(ctx, createReq)
	if err != nil {
		common.RespondError(c, code, err.Error())
		return
	}
	id, _ := result["id"].(string)
	kb, err := dao.NewKnowledgebaseDAO().GetByID(ctx, dao.DB, id)
	if err != nil {
		respondWorkspaceError(c, err)
		return
	}
	common.RespondSuccess(c, workspaceLibraryFromKB(kb), "success")
}
