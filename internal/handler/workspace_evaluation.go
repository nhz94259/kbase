package handler

import (
	"errors"

	"github.com/gin-gonic/gin"

	"ragflow/internal/common"
	"ragflow/internal/compliance"
	"ragflow/internal/permission"
	"ragflow/internal/service/workspaceevaluation"
)

type WorkspaceEvaluationHandler struct {
	service *workspaceevaluation.Service
}

func NewWorkspaceEvaluationHandler() *WorkspaceEvaluationHandler {
	return &WorkspaceEvaluationHandler{service: workspaceevaluation.NewService()}
}

func (h *WorkspaceEvaluationHandler) Run(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantMember)
	if !ok {
		return
	}
	var req workspaceevaluation.RunRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.RespondError(c, common.CodeArgumentError, err.Error())
		return
	}
	if err := compliance.ValidateQuestion(ctx, req.Query); err != nil {
		common.RespondError(c, common.CodeArgumentError, err.Error())
		return
	}
	record, err := h.service.Run(ctx, req)
	if err != nil {
		respondWorkspaceEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, record, "success")
}

func (h *WorkspaceEvaluationHandler) Save(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantMember)
	if !ok {
		return
	}
	record, err := h.service.Save(ctx, c.Param("id"))
	if err != nil {
		respondWorkspaceEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, record, "success")
}

func (h *WorkspaceEvaluationHandler) List(c *gin.Context) {
	ctx, ok := WorkspaceTeamContext(c, permission.TenantMember)
	if !ok {
		return
	}
	records, err := h.service.List(ctx)
	if err != nil {
		respondWorkspaceEvaluationError(c, err)
		return
	}
	common.RespondSuccess(c, records, "success")
}

func respondWorkspaceEvaluationError(c *gin.Context, err error) {
	if respondPermissionErrorIf(c, err, false) {
		return
	}
	if errors.Is(err, workspaceevaluation.ErrInvalidQuery) || errors.Is(err, workspaceevaluation.ErrInvalidScope) {
		common.RespondError(c, common.CodeArgumentError, err.Error())
		return
	}
	// Retrieval errors (such as incompatible embedding models or missing model
	// credentials) must be visible to the user; use the native search error envelope.
	common.RespondError(c, common.CodeDataError, err.Error())
}
